"""CAMB / CLASS lab adapter: Boltzmann CMB spectra and matter P(k) via camb / classy.

`compute` is the whole science path and imports only stdlib, numpy, and camb / classy.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(obs_path, opt, log=print, _plot_data=None):
    """Run CAMB or CLASS Boltzmann solver and optionally compare against an uploaded table."""
    import csv
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import re
    import numpy as np

    code_target = str(opt["code_target"]).strip().lower()
    if code_target not in ("camb", "class"):
        raise ValueError(f"Unsupported Boltzmann code_target {code_target!r}; expected 'camb' or 'class'")

    nonlinear_model = str(opt["nonlinear_model"]).strip().lower()
    if nonlinear_model not in ("linear", "halofit_takahashi", "hmcode2020"):
        raise ValueError(
            f"Unsupported nonlinear_model {nonlinear_model!r}; expected 'linear', 'halofit_takahashi', or 'hmcode2020'"
        )

    h0 = float(opt["h0"])
    ombh2 = float(opt["omega_b_h2"])
    omch2 = float(opt["omega_c_h2"])
    tau = float(opt["tau_reio"])
    ln10_as = float(opt["ln10_10_as"])
    ns = float(opt["n_s"])
    mnu = float(opt["sum_mnu_ev"])
    n_eff = float(opt["n_eff"])
    w0 = float(opt["w0"])
    wa = float(opt["wa"])
    r_tensor = float(opt["r_tensor"])
    z_pk = float(opt["redshift_pk"])
    lmax = int(opt["l_max"])
    num_k = int(opt["num_k"])

    for pname, val in (
        ("h0", h0),
        ("omega_b_h2", ombh2),
        ("omega_c_h2", omch2),
        ("tau_reio", tau),
        ("ln10_10_as", ln10_as),
        ("n_s", ns),
        ("sum_mnu_ev", mnu),
        ("n_eff", n_eff),
        ("w0", w0),
        ("wa", wa),
        ("r_tensor", r_tensor),
        ("redshift_pk", z_pk),
    ):
        if not math.isfinite(val):
            raise ValueError(f"Cosmological parameter {pname!r} must be finite")

    if h0 <= 0.0 or h0 < 20.0 or h0 > 150.0:
        raise ValueError(f"Non-physical Hubble constant H0={h0} km/s/Mpc; must be within [20, 150]")
    if ombh2 <= 0.0 or ombh2 > 0.1:
        raise ValueError(f"omega_b_h2 ({ombh2}) must be within (0, 0.1]")
    if omch2 <= 0.0 or omch2 > 0.5:
        raise ValueError(f"omega_c_h2 ({omch2}) must be within (0, 0.5]")
    if tau < 0.0 or tau > 0.5:
        raise ValueError(f"tau_reio ({tau}) must be within [0, 0.5]")
    if mnu < 0.0 or mnu > 5.0:
        raise ValueError(f"sum_mnu_ev ({mnu}) must be within [0, 5.0] eV")
    if n_eff <= 0.0 or n_eff > 10.0:
        raise ValueError(f"n_eff ({n_eff}) must be within (0, 10]")
    if r_tensor < 0.0 or r_tensor > 2.0:
        raise ValueError(f"r_tensor ({r_tensor}) must be within [0, 2.0]")
    if z_pk < 0.0 or z_pk > 20.0:
        raise ValueError(f"redshift_pk ({z_pk}) must be within [0, 20]")
    if lmax < 100 or lmax > 5000:
        raise ValueError(f"l_max ({lmax}) must be within [100, 5000]")
    if num_k < 8 or num_k > 1000:
        raise ValueError(f"num_k ({num_k}) must be within [8, 1000]")

    h = h0 / 100.0
    omega_m = (ombh2 + omch2 + mnu / 93.14) / (h * h)
    if omega_m >= 0.96:
        raise ValueError(
            f"Total matter density Omega_m={omega_m:.4f} exceeds flat-universe closure bound (Omega_m < 0.96)"
        )
    if w0 + wa >= 0.0:
        raise ValueError(
            f"Dark energy parameters (w0={w0}, wa={wa}) violate early matter domination (requires w0 + wa < 0)"
        )

    a_s = math.exp(ln10_as) * 1.0e-10
    t_cmb_uk = 2.7255e6

    # Sampled multipole grid matching CAMB/CLASS acoustic features up to lmax
    raw_ells = [2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 40, 50, 75, 100, 130, 160, 190, 220, 250, 300]
    ell_cur = 350
    while ell_cur <= lmax:
        raw_ells.append(ell_cur)
        ell_cur += 50 if ell_cur < 1500 else 100
    if raw_ells[-1] != lmax:
        raw_ells.append(lmax)
    ells = [el for el in raw_ells if 2 <= el <= lmax]
    k_h_grid = [float(val) for val in np.geomspace(1.0e-4, 10.0, num_k)]

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    def _parse_obs_table(path_str):
        p = Path(path_str)
        if not p.is_file():
            raise ValueError(f"Observations file not found: {p}")
        lines = [ln for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
        if len(lines) < 2:
            raise ValueError("Observations table must have a header row and at least one data row")
        if p.suffix.lower() == ".tsv" or ("\t" in lines[0] and "," not in lines[0]):
            reader = csv.DictReader(lines, delimiter="\t")
            rows = [{(k or "").strip(): (v.strip() if isinstance(v, str) else v) for k, v in r.items()} for r in reader]
        elif "," in lines[0]:
            reader = csv.DictReader(lines, delimiter=",")
            rows = [{(k or "").strip(): (v.strip() if isinstance(v, str) else v) for k, v in r.items()} for r in reader]
        else:
            hdr = lines[0].split()
            rows = []
            for ln in lines[1:]:
                parts = ln.split()
                if len(parts) < len(hdr):
                    raise ValueError(f"Observations row has fewer columns than header: {ln!r}")
                rows.append(dict(zip(hdr, parts)))
        if not rows:
            raise ValueError("Observations table contains no data rows")
        return rows

    def _evaluate_obs(obs_rows, cmb, matter_pk):
        def _find_key(row, cands, *, exact_only=()):
            lmap = {str(k).strip().lower(): str(k) for k in row.keys()}
            for c in cands:
                if c in lmap:
                    return lmap[c]
            for c in cands:
                if len(c) < 2 or c in exact_only:
                    continue
                c_toks = tuple(t for t in re.split(r"[^a-z0-9]+", c) if t)
                for lk, orig in lmap.items():
                    toks = tuple(t for t in re.split(r"[^a-z0-9]+", lk) if t)
                    if len(c_toks) == 1:
                        if c_toks[0] in toks:
                            return orig
                    elif c_toks and len(toks) >= len(c_toks):
                        for i in range(len(toks) - len(c_toks) + 1):
                            if toks[i : i + len(c_toks)] == c_toks:
                                return orig
            return None

        max_obs_rows = 250
        n_total_rows = len(obs_rows)
        rows_used = obs_rows[:max_obs_rows]
        n_truncated = max(0, n_total_rows - max_obs_rows)
        if n_truncated > 0:
            log(f"Warning: truncated uploaded observations from {n_total_rows} to {max_obs_rows} rows")

        first = obs_rows[0]
        ell_key = _find_key(first, ("ell", "multipole", "l"), exact_only=("l",))
        k_key = _find_key(first, ("k_h_mpc", "k_mpc", "k_h", "k", "wavenumber"), exact_only=("k",))
        err_key = _find_key(first, ("err", "sigma", "error", "unc", "uncertainty", "d_err", "pk_err"))

        if ell_key is not None and cmb:
            channels = (
                ("tt", ("d_tt_uk2", "d_tt", "dl_tt", "cl_tt", "c_tt", "tt")),
                ("te", ("d_te_uk2", "d_te", "dl_te", "cl_te", "c_te", "te")),
                ("ee", ("d_ee_uk2", "d_ee", "dl_ee", "cl_ee", "c_ee", "ee")),
                ("bb", ("d_bb_uk2", "d_bb", "dl_bb", "cl_bb", "c_bb", "bb")),
                ("phiphi", ("d_phiphi_1e7", "d_phiphi", "phiphi", "pp")),
            )
            chosen_ch = "tt"
            y_key = None
            for ch, cands in channels:
                kf = _find_key(first, cands)
                if kf is not None and kf != ell_key:
                    chosen_ch = ch
                    y_key = kf
                    break
            if y_key is None:
                y_key = _find_key(first, ("dl", "d_ell", "cl", "power", "y", "value"), exact_only=("y",))
            if y_key is None or y_key == ell_key:
                raise ValueError("CMB observations table lacks a power spectrum column (e.g., d_tt_uk2)")

            y_toks = tuple(t for t in re.split(r"[^a-z0-9]+", y_key.strip().lower()) if t)
            is_cl = chosen_ch != "phiphi" and (
                y_key.strip().lower() in ("cl", "cl_tt", "c_tt", "cl_te", "c_te", "cl_ee", "c_ee", "cl_bb", "c_bb")
                or "cl" in y_toks
            )
            if is_cl:
                log(
                    f"Converting CMB {chosen_ch.upper()} column {y_key!r} from C_ell to "
                    "D_ell = ell*(ell+1)/(2*pi)*C_ell"
                )

            fmap = {
                "tt": "d_tt_uk2",
                "te": "d_te_uk2",
                "ee": "d_ee_uk2",
                "bb": "d_bb_uk2",
                "phiphi": "d_phiphi_1e7",
            }
            mx = np.asarray([float(pt["ell"]) for pt in cmb], dtype=float)
            my = np.asarray([float(pt[fmap[chosen_ch]]) for pt in cmb], dtype=float)
            ell_min, ell_max = float(mx[0]), float(mx[-1])
            pts = []
            chi2 = 0.0
            frac_sq = []
            n_excluded = 0
            n_synthesized_err = 0
            for row in rows_used:
                xv = fin(row.get(ell_key))
                yv = fin(row.get(y_key))
                if xv is None or yv is None:
                    continue
                if xv < ell_min or xv > ell_max:
                    n_excluded += 1
                    continue
                eraw = fin(row.get(err_key)) if err_key else None
                if is_cl:
                    cl_fac = xv * (xv + 1.0) / (2.0 * math.pi)
                    yv = yv * cl_fac
                    if eraw is not None:
                        eraw = eraw * cl_fac
                pred = float(np.interp(xv, mx, my))
                if eraw is not None and eraw > 0.0:
                    ev = eraw
                else:
                    ev = max(1e-6, abs(yv) * 0.05)
                    n_synthesized_err += 1
                resid = yv - pred
                chi2 += (resid / ev) ** 2
                frac_sq.append((resid / max(1e-6, abs(pred))) ** 2)
                pts.append({"x": xv, "y": yv, "err": ev, "model": pred, "residual": resid})
            if n_excluded > 0:
                log(
                    f"Warning: excluded {n_excluded} CMB observation row(s) outside computed multipole range "
                    f"[{int(ell_min)}, {int(ell_max)}]"
                )
            if n_synthesized_err > 0:
                log(
                    f"Warning: synthesized 5% uncertainty for {n_synthesized_err} CMB point(s) "
                    "without valid positive error bars"
                )
            if not pts:
                raise ValueError(
                    f"Observations table contained no valid CMB multipole rows within "
                    f"[{int(ell_min)}, {int(ell_max)}] (excluded {n_excluded} out-of-range)"
                )
            return {
                "kind": "cmb",
                "channel": chosen_ch,
                "n_points": len(pts),
                "n_total_rows": n_total_rows,
                "n_truncated_rows": n_truncated,
                "n_excluded_out_of_range": n_excluded,
                "n_synthesized_err": n_synthesized_err,
                "converted_from_cl": is_cl,
                "valid_range": [int(ell_min), int(ell_max)],
                "chi2": round(chi2, 4),
                "reduced_chi2": round(chi2 / len(pts), 4),
                "rms_frac_residual": round(math.sqrt(sum(frac_sq) / len(frac_sq)), 5),
                "points": pts,
            }

        if k_key is not None and matter_pk:
            y_key = _find_key(
                first,
                ("p_nl_mpc3_h3", "p_nl", "p_lin_mpc3_h3", "p_lin", "pk", "p_k", "power", "y", "value"),
                exact_only=("y",),
            )
            if y_key is None or y_key == k_key:
                raise ValueError("Matter P(k) observations table lacks a power column (e.g., p_nl_mpc3_h3)")
            k_from_mpc = k_key.strip().lower() in ("k_mpc", "k_1_mpc", "k_inv_mpc")
            if k_from_mpc:
                log(f"Converting wavenumber column {k_key!r} from 1/Mpc to h/Mpc using h={h:.5f}")
            use_lin = "lin" in y_key.lower()
            mk = np.asarray([float(pt["k_h_mpc"]) for pt in matter_pk], dtype=float)
            mp = np.asarray(
                [float(pt["p_lin_mpc3_h3" if use_lin else "p_nl_mpc3_h3"]) for pt in matter_pk],
                dtype=float,
            )
            k_min, k_max = float(mk[0]), float(mk[-1])
            log_mk = np.log10(np.maximum(mk, 1e-12))
            log_mp = np.log10(np.maximum(mp, 1e-30))
            pts = []
            chi2 = 0.0
            frac_sq = []
            n_excluded = 0
            n_synthesized_err = 0
            for row in rows_used:
                kv_raw = fin(row.get(k_key))
                pv = fin(row.get(y_key))
                if kv_raw is None or pv is None or kv_raw <= 0.0 or pv <= 0.0:
                    continue
                kv = (kv_raw / h) if k_from_mpc else kv_raw
                if kv < k_min or kv > k_max:
                    n_excluded += 1
                    continue
                pred = float(10.0 ** float(np.interp(math.log10(kv), log_mk, log_mp)))
                eraw = fin(row.get(err_key)) if err_key else None
                if eraw is not None and eraw > 0.0:
                    ev = eraw
                else:
                    ev = max(1e-6, abs(pv) * 0.05)
                    n_synthesized_err += 1
                resid = pv - pred
                chi2 += (resid / ev) ** 2
                frac_sq.append((resid / max(1e-6, abs(pred))) ** 2)
                pts.append({"x": kv, "y": pv, "err": ev, "model": pred, "residual": resid})
            if n_excluded > 0:
                log(
                    f"Warning: excluded {n_excluded} P(k) observation row(s) outside computed range "
                    f"[{k_min:.3e}, {k_max:.3e}] h/Mpc"
                )
            if n_synthesized_err > 0:
                log(
                    f"Warning: synthesized 5% uncertainty for {n_synthesized_err} P(k) point(s) "
                    "without valid positive error bars"
                )
            if not pts:
                raise ValueError(
                    f"Observations table contained no valid positive P(k) rows within "
                    f"[{k_min:.3e}, {k_max:.3e}] h/Mpc (excluded {n_excluded} out-of-range)"
                )
            return {
                "kind": "pk",
                "channel": "linear" if use_lin else "nonlinear",
                "n_points": len(pts),
                "n_total_rows": n_total_rows,
                "n_truncated_rows": n_truncated,
                "n_excluded_out_of_range": n_excluded,
                "n_synthesized_err": n_synthesized_err,
                "k_unit_converted_from_mpc": k_from_mpc,
                "valid_range": [float(f"{k_min:.6e}"), float(f"{k_max:.6e}")],
                "chi2": round(chi2, 4),
                "reduced_chi2": round(chi2 / len(pts), 4),
                "rms_frac_residual": round(math.sqrt(sum(frac_sq) / len(frac_sq)), 5),
                "points": pts,
            }

        raise ValueError(
            "Observations table must contain (ell, d_tt_uk2, ...) or (k_h_mpc, p_nl_mpc3_h3, ...) columns"
        )

    obs_rows = _parse_obs_table(obs_path) if obs_path else None

    if code_target == "class":
        try:
            import classy
            from classy import Class
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'classy'. Install the 'dyn' managed environment "
                "(or run: pip install classy)."
            ) from exc
        try:
            pkg_version = meta.version("classy")
        except Exception:
            pkg_version = str(getattr(classy, "__version__", "installed"))

        log(f"classy {pkg_version}: running CLASS Boltzmann solver (l_max={lmax}, nl={nonlinear_model})")
        class_params = {
            "h": h,
            "omega_b": ombh2,
            "omega_cdm": omch2,
            "tau_reio": tau,
            "A_s": a_s,
            "n_s": ns,
            "output": "tCl,pCl,lCl,mPk",
            "lensing": "yes",
            "l_max_scalars": lmax,
            "P_k_max_h/Mpc": 10.0,
            "z_max_pk": max(z_pk, 0.5),
        }
        if mnu > 0.0:
            neff_per_species = 1.0132
            if n_eff >= 3.0 * neff_per_species:
                deg_ncdm = 3.0
                n_ur = max(0.0, n_eff - 3.0 * neff_per_species)
            else:
                deg_ncdm = max(0.1, n_eff / neff_per_species)
                n_ur = 0.0
            class_params["N_ncdm"] = 1
            class_params["m_ncdm"] = mnu / deg_ncdm
            class_params["deg_ncdm"] = deg_ncdm
            class_params["N_ur"] = n_ur
        else:
            class_params["N_ncdm"] = 0
            class_params["N_ur"] = max(0.0, n_eff)

        if abs(w0 + 1.0) > 1e-6 or abs(wa) > 1e-6:
            class_params["w0_fld"] = w0
            class_params["wa_fld"] = wa
            class_params["Omega_Lambda"] = 0.0

        if r_tensor > 0.0:
            class_params["modes"] = "s,t"
            class_params["r"] = r_tensor

        if nonlinear_model == "halofit_takahashi":
            class_params["non linear"] = "halofit"
        elif nonlinear_model == "hmcode2020":
            class_params["non linear"] = "hmcode"
            class_params["hmcode_version"] = "2020"

        cosmo = Class()
        try:
            cosmo.set(class_params)
            cosmo.compute()
            sigma8 = float(cosmo.sigma8())
            r_d = float(cosmo.rs_drag())
            theta_100 = float(cosmo.theta_s_100())
            age_gyr = fin(cosmo.age()) if hasattr(cosmo, "age") else None
            omega_m_out = fin(cosmo.Omega_m()) if hasattr(cosmo, "Omega_m") else omega_m
            s_8 = sigma8 * math.sqrt(omega_m_out / 0.3) if omega_m_out and omega_m_out > 0.0 else None

            cmb_out = []
            cls = cosmo.lensed_cl(lmax)
            raw_cls = cosmo.raw_cl(lmax) if hasattr(cosmo, "raw_cl") else None
            for ell in ells:
                if ell >= len(cls.get("tt", [])):
                    continue
                fac = ell * (ell + 1.0) / (2.0 * math.pi) * (t_cmb_uk ** 2)
                d_tt = float(cls["tt"][ell]) * fac
                d_te = float(cls["te"][ell]) * fac if "te" in cls else 0.0
                d_ee = float(cls["ee"][ell]) * fac if "ee" in cls else 0.0
                d_bb_tot = float(cls["bb"][ell]) * fac if "bb" in cls else 0.0
                d_bb_tensor = (
                    float(raw_cls["bb"][ell]) * fac
                    if (raw_cls is not None and "bb" in raw_cls and ell < len(raw_cls["bb"]))
                    else 0.0
                )
                # Note: CLASS returns total lensed BB (lensed_cl) and unlensed primordial tensor BB (raw_cl);
                # subtracting raw_cl["bb"] approximates lensing BB by neglecting sub-percent lensing of tensors when r > 0.
                d_bb_lens = max(0.0, d_bb_tot - d_bb_tensor)
                d_pp = (
                    float(cls["pp"][ell]) * ((ell * (ell + 1.0)) ** 2) / (2.0 * math.pi) * 1.0e7
                    if "pp" in cls and ell < len(cls["pp"])
                    else 0.0
                )
                cmb_out.append({
                    "ell": int(ell),
                    "d_tt_uk2": round(d_tt, 4),
                    "d_te_uk2": round(d_te, 4),
                    "d_ee_uk2": round(d_ee, 4),
                    "d_bb_uk2": round(d_bb_tot, 6),
                    "d_bb_tensor_uk2": round(d_bb_tensor, 6),
                    "d_bb_lensing_uk2": round(d_bb_lens, 6),
                    "d_phiphi_1e7": round(d_pp, 6),
                })

            pk_out = []
            has_pk_lin = hasattr(cosmo, "pk_lin")
            for k_h in k_h_grid:
                k_mpc = float(k_h * h)
                p_nl = max(1e-12, float(cosmo.pk(k_mpc, z_pk)) * (h ** 3))
                p_lin = max(1e-12, float(cosmo.pk_lin(k_mpc, z_pk)) * (h ** 3)) if has_pk_lin else p_nl
                if nonlinear_model == "linear":
                    p_nl = p_lin
                pk_out.append({
                    "k_h_mpc": float(f"{k_h:.6e}"),
                    "k_mpc": float(f"{k_mpc:.6e}"),
                    "p_lin_mpc3_h3": float(f"{p_lin:.6e}"),
                    "p_nl_mpc3_h3": float(f"{p_nl:.6e}"),
                    "nl_boost_ratio": round(p_nl / max(1e-12, p_lin), 5),
                })
        finally:
            cosmo.struct_cleanup()
            cosmo.empty()

        derived = {
            "h": round(h, 6),
            "omega_m": round(omega_m_out, 5) if omega_m_out is not None else None,
            "r_d_mpc": round(r_d, 4),
            "theta_star_100": round(theta_100, 5),
            "sigma_8_z0": round(sigma8, 5),
            "s_8": round(s_8, 5) if s_8 is not None else None,
            "age_gyr": round(age_gyr, 4) if age_gyr is not None else None,
        }
        pkg_name = "classy"
    else:
        try:
            import camb
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'camb'. Install the 'dyn' managed environment "
                "(or run: pip install camb)."
            ) from exc
        try:
            pkg_version = meta.version("camb")
        except Exception:
            pkg_version = str(getattr(camb, "__version__", "installed"))

        log(f"camb {pkg_version}: running CAMB Boltzmann solver (l_max={lmax}, nl={nonlinear_model})")
        camb_model = getattr(camb, "model", None)
        pars = camb.CAMBparams()
        pars.set_cosmology(H0=h0, ombh2=ombh2, omch2=omch2, mnu=mnu, nnu=n_eff, tau=tau)
        pars.InitPower.set_params(As=a_s, ns=ns, r=r_tensor)
        if hasattr(pars, "set_dark_energy"):
            pars.set_dark_energy(w=w0, wa=wa, dark_energy_model="ppf")
        pars.set_for_lmax(lmax, lens_potential_accuracy=1 if nonlinear_model != "linear" else 0)
        pars.WantTensors = r_tensor > 0.0
        redshifts = sorted({0.0, z_pk}, reverse=True)
        pars.set_matter_power(redshifts=redshifts, kmax=max(10.0, 10.5 * h))
        if camb_model is not None:
            pars.NonLinear = (
                camb_model.NonLinear_none if nonlinear_model == "linear" else camb_model.NonLinear_both
            )
        if hasattr(pars, "NonLinearModel") and hasattr(pars.NonLinearModel, "set_params"):
            halofit_ver = "mead2020" if nonlinear_model == "hmcode2020" else "takahashi"
            pars.NonLinearModel.set_params(halofit_version=halofit_ver)

        results = camb.get_results(pars)
        derived_raw = results.get_derived_params() or {}
        sigma8 = float(results.get_sigma8_0())
        s_8 = sigma8 * math.sqrt(omega_m / 0.3)

        cmb_out = []
        powers = results.get_cmb_power_spectra(CMB_unit="muK") or {}
        total = powers.get("total")
        lensed_scalar = powers.get("lensed_scalar")
        tensor = powers.get("tensor")
        lens_pot = powers.get("lens_potential")
        if total is not None and len(total) > 2:
            for ell in ells:
                if ell >= len(total):
                    continue
                row_tot = total[ell]
                d_tt = float(row_tot[0])
                d_ee = float(row_tot[1])
                d_bb = float(row_tot[2])
                d_te = float(row_tot[3])
                d_bb_lens = (
                    float(lensed_scalar[ell][2])
                    if (lensed_scalar is not None and ell < len(lensed_scalar))
                    else d_bb
                )
                d_bb_tensor = (
                    float(tensor[ell][2])
                    if (tensor is not None and ell < len(tensor))
                    else max(0.0, d_bb - d_bb_lens)
                )
                d_pp = (
                    float(lens_pot[ell][0]) * 1.0e7
                    if (lens_pot is not None and ell < len(lens_pot))
                    else 0.0
                )
                cmb_out.append({
                    "ell": int(ell),
                    "d_tt_uk2": round(d_tt, 4),
                    "d_te_uk2": round(d_te, 4),
                    "d_ee_uk2": round(d_ee, 4),
                    "d_bb_uk2": round(d_bb, 6),
                    "d_bb_tensor_uk2": round(d_bb_tensor, 6),
                    "d_bb_lensing_uk2": round(d_bb_lens, 6),
                    "d_phiphi_1e7": round(d_pp, 6),
                })

        pk_out = []
        kh_lin_raw, z_lin_arr, pk_lin_arr = results.get_linear_matter_power_spectrum(
            hubble_units=True,
            k_hunit=True,
            have_power_spectra=True,
            nonlinear=False,
        )
        z_lin_idx = int(np.argmin(np.abs(np.asarray(z_lin_arr, dtype=float) - z_pk)))
        kh_lin_arr = np.asarray(kh_lin_raw, dtype=float)
        pk_lin_raw = np.asarray(pk_lin_arr[z_lin_idx], dtype=float)
        pos_lin = (kh_lin_arr > 0.0) & (pk_lin_raw > 0.0)
        k_grid_arr = np.asarray(k_h_grid, dtype=float)
        pk_lin_grid = 10.0 ** np.interp(
            np.log10(k_grid_arr),
            np.log10(kh_lin_arr[pos_lin]),
            np.log10(pk_lin_raw[pos_lin]),
        )

        if nonlinear_model != "linear":
            kh_nl_raw, z_nl_arr, pk_nl_arr = results.get_nonlinear_matter_power_spectrum(
                hubble_units=True,
                k_hunit=True,
                have_power_spectra=True,
            )
            z_nl_idx = int(np.argmin(np.abs(np.asarray(z_nl_arr, dtype=float) - z_pk)))
            kh_nl_arr = np.asarray(kh_nl_raw, dtype=float)
            pk_nl_raw = np.asarray(pk_nl_arr[z_nl_idx], dtype=float)
            pos_nl = (kh_nl_arr > 0.0) & (pk_nl_raw > 0.0)
            pk_nl_grid = 10.0 ** np.interp(
                np.log10(k_grid_arr),
                np.log10(kh_nl_arr[pos_nl]),
                np.log10(pk_nl_raw[pos_nl]),
            )
        else:
            pk_nl_grid = pk_lin_grid

        for idx, k_h in enumerate(k_h_grid):
            p_lin_f = max(1e-12, float(pk_lin_grid[idx]))
            p_nl_f = max(1e-12, float(pk_nl_grid[idx]))
            pk_out.append({
                "k_h_mpc": float(f"{k_h:.6e}"),
                "k_mpc": float(f"{(k_h * h):.6e}"),
                "p_lin_mpc3_h3": float(f"{p_lin_f:.6e}"),
                "p_nl_mpc3_h3": float(f"{p_nl_f:.6e}"),
                "nl_boost_ratio": round(p_nl_f / max(1e-12, p_lin_f), 5),
            })

        r_d_val = fin(derived_raw.get("rdrag"))
        theta_val = fin(derived_raw.get("thetastar"))
        age_val = fin(derived_raw.get("age"))
        derived = {
            "h": round(h, 6),
            "omega_m": round(omega_m, 5),
            "r_d_mpc": round(r_d_val, 4) if r_d_val is not None else None,
            "theta_star_100": round(theta_val, 5) if theta_val is not None else None,
            "sigma_8_z0": round(sigma8, 5),
            "s_8": round(s_8, 5),
            "age_gyr": round(age_val, 4) if age_val is not None else None,
        }
        pkg_name = "camb"

    uploaded_eval = _evaluate_obs(obs_rows, cmb_out, pk_out) if obs_rows is not None else None

    if _plot_data is not None:
        _plot_data["cmb"] = cmb_out
        _plot_data["matter_pk"] = pk_out
        _plot_data["uploaded_evaluation"] = uploaded_eval
        _plot_data["package"] = pkg_name

    return {
        "code_target": code_target,
        "package": pkg_name,
        "package_version": pkg_version,
        "nonlinear_model": nonlinear_model,
        "redshift_pk": z_pk,
        "l_max": lmax,
        "num_k": len(pk_out),
        "derived": derived,
        "cmb": cmb_out,
        "matter_pk": pk_out,
        "uploaded_evaluation": uploaded_eval,
    }


def _figure(obs_path, opt, png_path, plot_data=None):
    """Plot CMB TT/EE angular power spectrum and linear/nonlinear matter power spectrum P(k)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    if plot_data is None:
        plot_data = {}
        compute(obs_path, opt, log=lambda _: None, _plot_data=plot_data)

    cmb = plot_data.get("cmb", [])
    pk = plot_data.get("matter_pk", [])
    up_eval = plot_data.get("uploaded_evaluation")
    pkg = plot_data.get("package", opt["code_target"])

    fig, (ax_cmb, ax_pk) = plt.subplots(1, 2, figsize=(10.5, 4.0), dpi=120)
    if cmb:
        ells = [p["ell"] for p in cmb]
        ax_cmb.plot(ells, [p["d_tt_uk2"] for p in cmb], color="#1f4e78", lw=1.7, label=r"$D_\ell^{TT}$")
        if up_eval and up_eval["kind"] == "cmb" and up_eval["channel"] == "tt":
            pts = up_eval["points"]
            ax_cmb.errorbar(
                [p["x"] for p in pts],
                [p["y"] for p in pts],
                yerr=[p["err"] for p in pts],
                fmt="o",
                ms=4,
                color="#d95f02",
                label=f"Uploaded (chi2/n={up_eval['reduced_chi2']:.2f})",
            )
    ax_cmb.set_xscale("log")
    ax_cmb.set_xlabel(r"Multipole $\ell$")
    ax_cmb.set_ylabel(r"$D_\ell^{TT}\;[\mu\mathrm{K}^2]$")
    ax_cmb.set_title(f"CMB Power Spectrum ({pkg})")
    ax_cmb.legend(frameon=False, fontsize=8)

    if pk:
        ks = [p["k_h_mpc"] for p in pk]
        ax_pk.loglog(ks, [p["p_lin_mpc3_h3"] for p in pk], color="#64748b", ls="--", lw=1.3, label="Linear P(k)")
        ax_pk.loglog(ks, [p["p_nl_mpc3_h3"] for p in pk], color="#1b9e77", lw=1.7, label=f"P(k) ({opt['nonlinear_model']})")
        if up_eval and up_eval["kind"] == "pk":
            pts = up_eval["points"]
            ax_pk.errorbar(
                [p["x"] for p in pts],
                [p["y"] for p in pts],
                yerr=[p["err"] for p in pts],
                fmt="o",
                ms=4,
                color="#d95f02",
                label=f"Uploaded (chi2/n={up_eval['reduced_chi2']:.2f})",
            )
    ax_pk.set_xlabel(r"$k\;[h\,\mathrm{Mpc}^{-1}]$")
    ax_pk.set_ylabel(r"$P(k)\;[(\mathrm{Mpc}/h)^3]$")
    ax_pk.set_title(f"Matter Power Spectrum (z={opt['redshift_pk']:.2f})")
    ax_pk.legend(frameon=False, fontsize=8)

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def compute_spectra(ctx, inputs, options):
    obs_path = inputs.get("observations")
    ctx.progress(None, f"running {options['code_target']} Boltzmann cosmology solver")
    plot_data = {} if options["figure"] else None
    res = compute(obs_path, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("Boltzmann CMB & P(k)", res["package"], res["package_version"], module=res["package"])
    ctx.progress(0.7, "writing results")

    d = res["derived"]
    der_cols = [
        {"id": "h", "label": "$h$"},
        {"id": "omega_m", "label": "$\\Omega_m$"},
        {"id": "r_d_mpc", "label": "$r_d$", "unit": "Mpc"},
        {"id": "theta_star_100", "label": "$100\\theta_*$"},
        {"id": "sigma_8_z0", "label": "$\\sigma_8(0)$"},
        {"id": "s_8", "label": "$S_8$"},
        {"id": "age_gyr", "label": "Age", "unit": "Gyr"},
    ]
    rel = ctx.write_json("derived.json", _table(der_cols, [[d[c["id"]] for c in der_cols]]))
    ctx.artifact("table", rel, f"{res['package']} derived cosmological parameters")

    cmb_cols = [
        {"id": "ell", "label": "$\\ell$"},
        {"id": "d_tt_uk2", "label": "$D_\\ell^{TT}$", "unit": "uK^2"},
        {"id": "d_te_uk2", "label": "$D_\\ell^{TE}$", "unit": "uK^2"},
        {"id": "d_ee_uk2", "label": "$D_\\ell^{EE}$", "unit": "uK^2"},
        {"id": "d_bb_uk2", "label": "$D_\\ell^{BB}$", "unit": "uK^2"},
        {"id": "d_phiphi_1e7", "label": "$10^7 D_\\ell^{\\phi\\phi}$"},
    ]
    rel = ctx.write_json("cmb.json", _table(cmb_cols, [[r[c["id"]] for c in cmb_cols] for r in res["cmb"]]))
    ctx.artifact("table", rel, "CMB angular power spectra")

    pk_cols = [
        {"id": "k_h_mpc", "label": "$k$", "unit": "h/Mpc"},
        {"id": "p_lin_mpc3_h3", "label": "$P_{\\rm lin}(k)$", "unit": "(Mpc/h)^3"},
        {"id": "p_nl_mpc3_h3", "label": "$P_{\\rm nl}(k)$", "unit": "(Mpc/h)^3"},
        {"id": "nl_boost_ratio", "label": "$P_{\\rm nl}/P_{\\rm lin}$"},
    ]
    rel = ctx.write_json(
        "matter_pk.json",
        _table(pk_cols, [[r[c["id"]] for c in pk_cols] for r in res["matter_pk"]]),
    )
    ctx.artifact("table", rel, "Matter power spectrum P(k)")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting CMB and matter power spectra")
        try:
            _figure(obs_path, options, ctx.out_dir / "spectra.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/spectra.png", f"{res['package']} CMB & matter P(k)")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    summary = {
        "code_target": res["code_target"],
        "package_version": res["package_version"],
        "sigma_8_z0": d.get("sigma_8_z0"),
        "r_d_mpc": d.get("r_d_mpc"),
    }
    if res["uploaded_evaluation"] is not None:
        summary["uploaded_reduced_chi2"] = res["uploaded_evaluation"]["reduced_chi2"]
    return summary


def run_script(action, inputs, options):
    """Standalone script that repeats this run with camb/classy directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    obs_ref = inputs.get("observations")
    return (
        '"""Repeat a HaloSight CAMB / CLASS lab run directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {obs_ref!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('package =', res['package'], 'sigma_8_z0 =', res['derived']['sigma_8_z0'])\n"
    )
