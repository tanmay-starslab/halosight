"""BAGPIPES lab adapter: Bayesian SED fitting and BC03 + Cloudy SPS via bagpipes.

`compute` is the whole science path and imports only stdlib, numpy, and bagpipes.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run bagpipes.fit (with observations) or bagpipes.model_galaxy (forward SPS)."""
    import contextlib
    import functools
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import sys
    import tempfile
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import bagpipes as pipes
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'bagpipes'. Install the 'sed' managed environment "
            "(or run: pip install bagpipes)."
        ) from exc

    try:
        bp_version = meta.version("bagpipes")
    except Exception:
        bp_version = str(getattr(pipes, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"observations": str(inputs)}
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

    mode_req = str(opt.get("mode", "auto")).strip().lower()
    if mode_req not in ("auto", "fit", "forward_model"):
        raise ValueError(f"Unsupported execution mode {mode_req!r}; expected auto, fit, or forward_model")

    data_kind_req = str(opt.get("data_kind", "auto")).strip().lower()
    if data_kind_req not in ("auto", "photometry", "spectrum"):
        raise ValueError(f"Unsupported data_kind {data_kind_req!r}; expected auto, photometry, or spectrum")

    sfh_model = str(opt.get("sfh_model", "dblplaw")).strip().lower()
    if sfh_model not in ("dblplaw", "delayed", "exponential"):
        raise ValueError(f"Unsupported sfh_model {sfh_model!r}; expected dblplaw, delayed, or exponential")

    dust_map = {
        "calzetti": "Calzetti",
        "salim": "Salim",
        "cardelli": "Cardelli",
        "smc": "SMC",
        "cf00": "CF00",
    }
    dust_raw = str(opt.get("dust_law", "Calzetti")).strip()
    dust_type = dust_map.get(dust_raw.lower())
    if dust_type is None:
        raise ValueError(
            f"Unsupported dust_law {dust_raw!r}; expected one of Calzetti, Salim, Cardelli, SMC, CF00"
        )

    redshift = float(opt["redshift"])
    redshift_window = float(opt.get("redshift_window", 0.35))
    log10_mass = float(opt["log10_mass_formed"])
    metallicity = float(opt["metallicity_zsun"])
    tau_gyr = float(opt["tau_gyr"])
    age_gyr = float(opt.get("age_gyr", 3.0))
    alpha = float(opt.get("alpha", 10.0))
    beta = float(opt.get("beta", 5.0))
    av_mag = float(opt["av_mag"])
    dust_eta = float(opt.get("dust_eta", 2.0))
    include_nebular = bool(opt.get("include_nebular", True))
    log_u = float(opt.get("log_u", -3.0))
    n_live = int(opt.get("n_live", 80))
    seed = int(opt.get("seed", 42))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()

    if not math.isfinite(redshift) or redshift <= 0.0 or redshift > 9.9:
        raise ValueError(f"redshift ({redshift}) must be finite and in (0, 9.9] for bagpipes BC03 grids")
    if not math.isfinite(redshift_window) or redshift_window < 0.0:
        raise ValueError(f"redshift_window ({redshift_window}) must be finite and >= 0")
    if not math.isfinite(log10_mass) or log10_mass < 4.0 or log10_mass > 14.0:
        raise ValueError(f"log10_mass_formed ({log10_mass}) must be finite and in [4, 14]")
    if not math.isfinite(metallicity) or metallicity <= 0.0 or metallicity > 5.0:
        raise ValueError(f"metallicity_zsun ({metallicity}) must be finite and in (0, 5]")
    if not math.isfinite(tau_gyr) or tau_gyr <= 0.0:
        raise ValueError(f"tau_gyr ({tau_gyr}) must be finite and > 0")
    if not math.isfinite(age_gyr) or age_gyr <= 0.0:
        raise ValueError(f"age_gyr ({age_gyr}) must be finite and > 0")
    if not math.isfinite(alpha) or alpha <= 0.0 or not math.isfinite(beta) or beta <= 0.0:
        raise ValueError("alpha and beta must be finite and > 0")
    if not math.isfinite(av_mag) or av_mag < 0.0:
        raise ValueError(f"av_mag ({av_mag}) must be finite and >= 0")
    if not math.isfinite(dust_eta) or dust_eta < 0.0:
        raise ValueError(f"dust_eta ({dust_eta}) must be finite and >= 0")
    if not math.isfinite(log_u) or log_u < -4.0 or log_u > -1.0:
        raise ValueError(f"log_u ({log_u}) must be finite and in [-4.0, -1.0]")
    if n_live < 20:
        raise ValueError(f"n_live ({n_live}) must be >= 20")
    if seed < 0:
        raise ValueError(f"seed ({seed}) must be >= 0")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    def _cosmic_age_gyr(z_val):
        utils_mod = getattr(pipes, "utils", None)
        cosmo_obj = getattr(utils_mod, "cosmo", None) if utils_mod is not None else None
        if cosmo_obj is not None and hasattr(cosmo_obj, "age"):
            try:
                val = cosmo_obj.age(float(z_val))
                return float(getattr(val, "value", val))
            except Exception:
                pass
        om = 0.3
        ol = 0.7
        h0_inv = 977.79222168 / 70.0
        n_steps = 128
        a_max = 1.0 / (1.0 + max(0.0, float(z_val)))
        da = a_max / n_steps
        tot = sum(da / (((i + 0.5) * da) * math.sqrt(om / (((i + 0.5) * da) ** 3) + ol)) for i in range(n_steps))
        return max(0.05, h0_inv * tot)

    obs_raw = inputs_map.get("observations")
    obs_points = []
    resolved_kind = None
    if obs_raw is not None and str(obs_raw).strip():
        obs_path = Path(str(obs_raw))
        if not obs_path.is_file():
            raise FileNotFoundError(f"Observations table not found: {obs_path}")
        raw_lines = obs_path.read_text(encoding="utf-8").splitlines()
        delim_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = delim_map[delim_opt]

        header_cols = None
        for line_no, raw_line in enumerate(raw_lines, start=1):
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if delim_opt == "auto" and "," in line and len(line.split(",")) >= 2:
                parts = [c.strip() for c in line.split(",")]
            else:
                parts = [c.strip() for c in line.split(sep)] if sep is not None else line.split()
            parts = [p for p in parts if p != ""]
            if len(parts) < 2:
                continue

            if not obs_points and header_cols is None:
                # Detect optional text header row
                try:
                    float(parts[0])
                    is_header = False
                except ValueError:
                    try:
                        float(parts[1])
                        is_header = False
                    except ValueError:
                        is_header = True
                if is_header:
                    header_cols = [c.lower().replace("-", "_") for c in parts]
                    continue

            if header_cols is not None:
                if len(parts) != len(header_cols):
                    raise ValueError(
                        f"Row {line_no} has {len(parts)} columns, expected {len(header_cols)} from header"
                    )
                row_map = dict(zip(header_cols, parts))
                band_lbl = row_map.get("band") or row_map.get("filter") or row_map.get("name")
                w_key = next(
                    (k for k in ("wave_um", "lam_um", "wavelength_um", "wave_a", "lam_a", "wavelength_a", "wave", "wavelength") if k in row_map),
                    None,
                )
                f_key = next((k for k in ("flux_ujy", "fnu_ujy", "flux", "f_nu") if k in row_map), None)
                e_key = next((k for k in ("err_ujy", "flux_err_ujy", "err", "error", "flux_err") if k in row_map), None)
                fw_key = next((k for k in ("fwhm_um", "width_um", "fwhm_a") if k in row_map), None)
                if w_key is None or f_key is None:
                    raise ValueError("Headered observations table must include wavelength and flux columns")
                try:
                    w_raw = float(row_map[w_key])
                    f_val = float(row_map[f_key])
                    e_val = float(row_map[e_key]) if e_key is not None else max(0.05 * abs(f_val), 1e-3)
                    fw_raw = float(row_map[fw_key]) if fw_key is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
                w_is_angstrom = w_key.endswith("_a")
                w_is_micron = w_key.endswith("_um")
                fw_is_angstrom = fw_key is not None and fw_key.endswith("_a")
            else:
                # Headerless: either [band, wave, flux, err] or [wave, flux, err]
                try:
                    float(parts[0])
                    has_band = False
                except ValueError:
                    has_band = True
                try:
                    if has_band:
                        if len(parts) < 3:
                            raise ValueError(f"Row {line_no} needs band, wave, flux[, err]: {line!r}")
                        band_lbl = parts[0]
                        w_raw = float(parts[1])
                        f_val = float(parts[2])
                        e_val = float(parts[3]) if len(parts) >= 4 else max(0.05 * abs(f_val), 1e-3)
                    else:
                        band_lbl = None
                        w_raw = float(parts[0])
                        f_val = float(parts[1])
                        e_val = float(parts[2]) if len(parts) >= 3 else max(0.05 * abs(f_val), 1e-3)
                except ValueError as exc:
                    raise ValueError(f"Non-numeric observation row {line_no}: {line!r}") from exc
                fw_raw = None
                w_is_angstrom = False
                w_is_micron = False
                fw_is_angstrom = False

            if not (math.isfinite(w_raw) and math.isfinite(f_val) and math.isfinite(e_val)):
                raise ValueError(f"Observation row {line_no} contains NaN or non-finite values")
            if w_raw <= 0.0:
                raise ValueError(f"Observation row {line_no} has non-positive wavelength {w_raw}")
            if e_val <= 0.0:
                raise ValueError(f"Observation row {line_no} has non-positive error {e_val}")
            if fw_raw is not None and (not math.isfinite(fw_raw) or fw_raw <= 0.0):
                raise ValueError(f"Observation row {line_no} has invalid filter FWHM {fw_raw}")

            obs_points.append({
                "band": band_lbl,
                "w_raw": w_raw,
                "w_is_angstrom": w_is_angstrom,
                "w_is_micron": w_is_micron,
                "fw_raw": fw_raw,
                "fw_is_angstrom": fw_is_angstrom,
                "flux_ujy": f_val,
                "err_ujy": e_val,
            })

        if not obs_points:
            raise ValueError("Observations table contains zero numeric data rows")

        # Resolve wavelength units (headerless or unitless header > 100 treated as Angstrom)
        median_w = float(np.median([p["w_raw"] for p in obs_points]))
        has_unit_col = any(p["w_is_angstrom"] or p["w_is_micron"] for p in obs_points)
        assume_angstrom = any(p["w_is_angstrom"] for p in obs_points) or (not has_unit_col and median_w > 100.0)
        if header_cols is not None and not has_unit_col and median_w > 100.0:
            log("bagpipes: inferred Angstrom units for unitless wavelength column (median > 100)")
        has_explicit_band = any(bool(pt["band"]) for pt in obs_points)
        for idx, pt in enumerate(obs_points, start=1):
            w_um = pt["w_raw"] * 1.0e-4 if assume_angstrom else pt["w_raw"]
            pt["wave_um"] = w_um
            pt["wave_a"] = w_um * 1.0e4
            if pt["fw_raw"] is not None:
                pt["fwhm_um"] = pt["fw_raw"] * 1.0e-4 if pt["fw_is_angstrom"] else pt["fw_raw"]
            else:
                pt["fwhm_um"] = 0.2 * w_um
            if not pt["band"]:
                pt["band"] = f"band_{idx:02d}"

        if data_kind_req == "auto":
            has_band_col = has_explicit_band or (
                header_cols is not None
                and any(k in header_cols for k in ("band", "filter", "name", "fwhm_um", "width_um", "fwhm_a"))
            )
            resolved_kind = "spectrum" if (len(obs_points) >= 25 and not has_band_col) else "photometry"
        else:
            resolved_kind = data_kind_req

        if resolved_kind == "photometry" and len(obs_points) < 2:
            raise ValueError("Photometry table needs at least 2 bands for bagpipes")
        if resolved_kind == "spectrum":
            if len(obs_points) < 16:
                raise ValueError(f"1D spectrum has only {len(obs_points)} pixels; need at least 16")
            waves_a_chk = np.asarray([p["wave_a"] for p in obs_points], dtype=float)
            if np.any(np.diff(waves_a_chk) <= 0.0):
                raise ValueError("1D spectrum wavelengths must be strictly increasing")

    do_fit = mode_req == "fit" or (mode_req == "auto" and bool(obs_points))
    if mode_req == "fit" and not obs_points:
        raise ValueError(
            "Bayesian fit mode requires an observations table (photometry or 1D spectrum). "
            "Upload a file, select the example, or choose mode='forward_model'."
        )

    np.random.seed(seed)
    # bagpipes builds its Nautilus sampler without a seed, so the same job gave another posterior each time.
    bp_fit = sys.modules.get("bagpipes.fitting.fit")
    if getattr(bp_fit, "Sampler", None) is not None:
        bp_fit.Sampler = functools.partial(bp_fit.Sampler, seed=seed)
    c_ang_s = 2.99792458e18

    def _build_dust(av_val):
        d = {"type": dust_type, "Av": av_val, "eta": dust_eta}
        if dust_type == "Salim":
            d["delta"] = -0.1
            d["B"] = 1.0
        elif dust_type == "CF00":
            d["n"] = 0.7
        return d

    def _write_filter_files(tmpdir, points):
        paths = []
        for idx, pt in enumerate(points):
            lam_a = pt["wave_a"]
            half_w = 0.5 * pt["fwhm_um"] * 1.0e4
            lo = max(50.0, lam_a - half_w)
            hi = lam_a + half_w
            margin = max(25.0, 0.05 * half_w)
            fpath = os.path.join(tmpdir, f"filt_{idx:03d}.txt")
            with open(fpath, "w", encoding="utf-8") as fh:
                fh.write(f"{max(20.0, lo - margin):.2f} 0.0\n")
                fh.write(f"{lo:.2f} 1.0\n")
                fh.write(f"{lam_a:.2f} 1.0\n")
                fh.write(f"{hi:.2f} 1.0\n")
                fh.write(f"{hi + margin:.2f} 0.0\n")
            paths.append(fpath)
        return paths

    default_bands = [
        ("galex_FUV", 0.153, 0.025),
        ("galex_NUV", 0.231, 0.075),
        ("sdss_u", 0.355, 0.056),
        ("sdss_g", 0.477, 0.138),
        ("sdss_r", 0.623, 0.137),
        ("sdss_i", 0.762, 0.153),
        ("sdss_z", 0.913, 0.137),
        ("twomass_J", 1.235, 0.162),
        ("twomass_H", 1.662, 0.251),
        ("twomass_Ks", 2.159, 0.262),
    ]

    posterior_summary = []
    ln_z = None
    ln_z_err = None
    chi2 = None
    chi2_red = None
    phot_rows = []
    spec_rows = []

    with tempfile.TemporaryDirectory(prefix="cgs-bagpipes-lab-") as tmp:
        if obs_points and resolved_kind == "photometry":
            filt_points = obs_points
            filt_list = _write_filter_files(tmp, filt_points)
            spec_wavs_obs = None
        elif obs_points and resolved_kind == "spectrum":
            filt_points = []
            filt_list = None
            spec_wavs_obs = np.asarray([p["wave_a"] for p in obs_points], dtype=float)
        else:
            filt_points = [
                {"band": b, "wave_um": w, "fwhm_um": fw, "wave_a": w * 1.0e4}
                for b, w, fw in default_bands
            ]
            filt_list = _write_filter_files(tmp, filt_points)
            spec_wavs_obs = None

        if do_fit:
            z_lo = max(0.001, redshift - redshift_window)
            z_hi = min(9.9, redshift + redshift_window)
            t_max = max(0.15, 0.95 * _cosmic_age_gyr(z_lo))
            m_lo = max(6.0, log10_mass - 2.0)
            m_hi = min(13.0, log10_mass + 2.0)
            av_hi = max(2.0, av_mag + 1.5)

            fit_inst = {
                "redshift": redshift if redshift_window == 0.0 else (z_lo, z_hi),
                "dust": _build_dust((0.0, av_hi)),
            }
            if sfh_model == "dblplaw":
                fit_inst["dblplaw"] = {
                    "tau": (0.05, t_max),
                    "alpha": alpha,
                    "beta": beta,
                    "massformed": (m_lo, m_hi),
                    "metallicity": (0.02, 2.5),
                }
            else:
                fit_inst[sfh_model] = {
                    "age": (0.05, t_max),
                    "tau": (0.05, 10.0),
                    "massformed": (m_lo, m_hi),
                    "metallicity": (0.02, 2.5),
                }
            if include_nebular:
                fit_inst["nebular"] = {"logU": log_u}

            def _count_free_params(inst):
                n_free = 0
                for val in inst.values():
                    if isinstance(val, dict):
                        n_free += _count_free_params(val)
                    elif isinstance(val, tuple) and len(val) == 2:
                        n_free += 1
                return n_free

            n_free_params = _count_free_params(fit_inst)

            is_spec = resolved_kind == "spectrum"
            fluxes_ujy = np.asarray([p["flux_ujy"] for p in obs_points], dtype=float)
            errs_ujy = np.asarray([p["err_ujy"] for p in obs_points], dtype=float)

            def _load_data(_obj_id):
                if is_spec:
                    # Convert uJy to erg/s/cm^2/A for bagpipes.galaxy
                    conv = 1.0e-29 * c_ang_s / (spec_wavs_obs ** 2)
                    return np.column_stack([spec_wavs_obs, fluxes_ujy * conv, errs_ujy * conv])
                return np.column_stack([fluxes_ujy, errs_ujy])

            log(
                f"bagpipes {bp_version}: running Nautilus Bayesian fit "
                f"(sfh={sfh_model}, dust={dust_type}, n_obs={len(obs_points)}, n_live={n_live})"
            )

            old_cwd = os.getcwd()
            utils_mod = getattr(pipes, "utils", None)
            old_wd = getattr(utils_mod, "working_dir", None) if utils_mod is not None else None
            if utils_mod is not None:
                utils_mod.working_dir = tmp
            os.chdir(tmp)
            try:
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    gal = pipes.galaxy(
                        "sed_target",
                        _load_data,
                        filt_list=filt_list,
                        spectrum_exists=is_spec,
                        photometry_exists=not is_spec,
                        phot_units="mujy",
                    )
                    fit_obj = pipes.fit(gal, fit_inst, run="sed_fit", n_posterior=200)
                    fit_obj.fit(
                        verbose=False,
                        sampler="nautilus",
                        n_live=n_live,
                        use_MPI=False,
                        n_eff=max(200, n_live * 2),
                    )
            finally:
                if utils_mod is not None and old_wd is not None:
                    utils_mod.working_dir = old_wd
                os.chdir(old_cwd)

            post = fit_obj.posterior.samples
            results_dict = getattr(fit_obj, "results", {}) or {}
            lnz_raw = results_dict.get("lnz")
            if isinstance(lnz_raw, (list, tuple, np.ndarray)):
                ln_z = fin(lnz_raw[0])
                if len(lnz_raw) > 1:
                    ln_z_err = fin(lnz_raw[1])
            elif lnz_raw is not None:
                ln_z = fin(lnz_raw)
                ln_z_err = fin(results_dict.get("lnz_err"))

            def _pct(key, label, unit=""):
                if key not in post:
                    return None
                arr = np.asarray(post[key], dtype=float)
                arr = arr[np.isfinite(arr)]
                if arr.size == 0:
                    return None
                p16, p50, p84 = np.percentile(arr, [16.0, 50.0, 84.0])
                rec = {
                    "parameter": label,
                    "key": key,
                    "unit": unit,
                    "p16": fin(p16),
                    "median": fin(p50),
                    "p84": fin(p84),
                }
                posterior_summary.append(rec)
                return fin(p50)

            def _pick(val, fallback):
                return val if val is not None else fallback

            z_best = _pick(_pct("redshift", "Redshift z"), redshift)
            m_form_best = _pick(_pct(f"{sfh_model}:massformed", "log10(M_formed / M_sun)", "Msun"), log10_mass)
            zmet_best = _pick(_pct(f"{sfh_model}:metallicity", "Metallicity Z / Z_sun", "Z_sun"), metallicity)
            tau_best = _pick(_pct(f"{sfh_model}:tau", "SFH timescale tau", "Gyr"), tau_gyr)
            age_best = _pick(_pct(f"{sfh_model}:age", "SFH age", "Gyr"), age_gyr)
            av_best = _pick(_pct("dust:Av", "Attenuation A_V", "mag"), av_mag)
            _pct("stellar_mass", "log10(M_* / M_sun)", "Msun")
            _pct("sfr", "SFR (100 Myr)", "Msun/yr")
            _pct("mass_weighted_age", "Mass-weighted age", "Gyr")

            best_comp = {"redshift": z_best, "dust": _build_dust(av_best)}
            if sfh_model == "dblplaw":
                best_comp["dblplaw"] = {
                    "tau": tau_best,
                    "alpha": alpha,
                    "beta": beta,
                    "massformed": m_form_best,
                    "metallicity": zmet_best,
                }
            else:
                best_comp[sfh_model] = {
                    "age": age_best,
                    "tau": tau_best,
                    "massformed": m_form_best,
                    "metallicity": zmet_best,
                }
            if include_nebular:
                best_comp["nebular"] = {"logU": log_u}

            rest_grid = np.geomspace(1200.0, 40000.0, 200) * (1.0 + z_best)
            eval_wavs = spec_wavs_obs if is_spec else rest_grid
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                mod_best = pipes.model_galaxy(
                    best_comp,
                    filt_list=filt_list,
                    spec_wavs=eval_wavs,
                    phot_units="mujy",
                )
            active_z = z_best
        else:
            t_univ = _cosmic_age_gyr(redshift)
            if sfh_model == "dblplaw" and tau_gyr >= t_univ:
                raise ValueError(
                    f"tau_gyr ({tau_gyr:.3f} Gyr) must be less than cosmic age {t_univ:.3f} Gyr at z={redshift}"
                )
            if sfh_model != "dblplaw" and age_gyr >= t_univ:
                raise ValueError(
                    f"age_gyr ({age_gyr:.3f} Gyr) must be less than cosmic age {t_univ:.3f} Gyr at z={redshift}"
                )

            comp = {"redshift": redshift, "dust": _build_dust(av_mag)}
            if sfh_model == "dblplaw":
                comp["dblplaw"] = {
                    "tau": tau_gyr,
                    "alpha": alpha,
                    "beta": beta,
                    "massformed": log10_mass,
                    "metallicity": metallicity,
                }
            else:
                comp[sfh_model] = {
                    "age": age_gyr,
                    "tau": tau_gyr,
                    "massformed": log10_mass,
                    "metallicity": metallicity,
                }
            if include_nebular:
                comp["nebular"] = {"logU": log_u}

            rest_grid = np.geomspace(1200.0, 40000.0, 200) * (1.0 + redshift)
            eval_wavs = spec_wavs_obs if spec_wavs_obs is not None else rest_grid
            log(f"bagpipes {bp_version}: evaluating model_galaxy BC03+Cloudy SPS (sfh={sfh_model}, z={redshift:.3f})")
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                mod_best = pipes.model_galaxy(
                    comp,
                    filt_list=filt_list,
                    spec_wavs=eval_wavs,
                    phot_units="mujy",
                )
            active_z = redshift
            n_free_params = 0

        def _chi2_stats(diffs):
            if not diffs:
                return None, None
            c2 = fin(sum(diffs))
            dof = len(diffs) - n_free_params
            c2_red = fin(c2 / dof) if (c2 is not None and dof > 0) else None
            return c2, c2_red

        sfh_obj = getattr(mod_best, "sfh", None)
        stellar_mass = fin(getattr(sfh_obj, "stellar_mass", log10_mass))
        formed_mass = fin(getattr(sfh_obj, "formed_mass", log10_mass))
        sfr = fin(getattr(sfh_obj, "sfr", 0.0))
        mw_age = fin(getattr(sfh_obj, "mass_weighted_age", age_gyr))

        if filt_points:
            phot_mod = np.asarray(getattr(mod_best, "photometry", []), dtype=float).ravel()
            phot_diffs = []
            for idx, pt in enumerate(filt_points):
                f_mod = fin(phot_mod[idx]) if idx < phot_mod.size else None
                f_obs = fin(pt.get("flux_ujy"))
                e_obs = fin(pt.get("err_ujy"))
                ab_mag = fin(-2.5 * math.log10(f_mod) + 23.9) if (f_mod is not None and f_mod > 1.0e-12) else None
                phot_rows.append({
                    "band": pt["band"],
                    "wave_um": round(pt["wave_um"], 5),
                    "flux_obs_ujy": round(f_obs, 6) if f_obs is not None else None,
                    "err_obs_ujy": round(e_obs, 6) if e_obs is not None else None,
                    "flux_model_ujy": round(f_mod, 6) if f_mod is not None else None,
                    "ab_mag_model": round(ab_mag, 4) if ab_mag is not None else None,
                })
                if obs_points and resolved_kind == "photometry":
                    if f_obs is not None and f_mod is not None and e_obs is not None and e_obs > 0.0:
                        phot_diffs.append(((f_obs - f_mod) / e_obs) ** 2)
            if obs_points and resolved_kind == "photometry":
                chi2, chi2_red = _chi2_stats(phot_diffs)

        spec_arr = np.asarray(getattr(mod_best, "spectrum", []), dtype=float)
        if spec_arr.ndim == 2 and spec_arr.shape[1] >= 2:
            spec_diffs = []
            for idx, row in enumerate(spec_arr):
                w_a = float(row[0])
                flam = float(row[1])
                if not (math.isfinite(w_a) and math.isfinite(flam)):
                    continue
                f_mod_ujy = max(0.0, flam * (w_a ** 2) / c_ang_s * 1.0e29)
                f_obs = fin(obs_points[idx]["flux_ujy"]) if (obs_points and resolved_kind == "spectrum" and idx < len(obs_points)) else None
                e_obs = fin(obs_points[idx]["err_ujy"]) if (obs_points and resolved_kind == "spectrum" and idx < len(obs_points)) else None
                spec_rows.append({
                    "wave_obs_um": round(w_a * 1.0e-4, 5),
                    "flux_model_ujy": round(f_mod_ujy, 6),
                    "flux_obs_ujy": round(f_obs, 6) if f_obs is not None else None,
                    "err_obs_ujy": round(e_obs, 6) if e_obs is not None else None,
                })
                if obs_points and resolved_kind == "spectrum":
                    if f_obs is not None and e_obs is not None and e_obs > 0.0:
                        spec_diffs.append(((f_obs - f_mod_ujy) / e_obs) ** 2)
            if obs_points and resolved_kind == "spectrum":
                chi2, chi2_red = _chi2_stats(spec_diffs)

    if _plot_data is not None:
        _plot_data["photometry"] = phot_rows
        _plot_data["spectrum"] = spec_rows
        _plot_data["redshift"] = active_z
        _plot_data["mode"] = "fit" if do_fit else "forward_model"

    if not posterior_summary:
        posterior_summary = [
            {"parameter": "Redshift z", "key": "redshift", "unit": "", "p16": None, "median": fin(active_z), "p84": None},
            {"parameter": "log10(M_* / M_sun)", "key": "stellar_mass", "unit": "Msun", "p16": None, "median": stellar_mass, "p84": None},
            {"parameter": "log10(M_formed / M_sun)", "key": "formed_mass", "unit": "Msun", "p16": None, "median": formed_mass, "p84": None},
            {"parameter": "SFR (100 Myr)", "key": "sfr", "unit": "Msun/yr", "p16": None, "median": sfr, "p84": None},
            {"parameter": "Mass-weighted age", "key": "mass_weighted_age", "unit": "Gyr", "p16": None, "median": mw_age, "p84": None},
        ]

    return {
        "bagpipes_version": bp_version,
        "execution_mode": "fit" if do_fit else "forward_model",
        "data_kind": resolved_kind or "none",
        "sfh_model": sfh_model,
        "dust_law": dust_type,
        "include_nebular": include_nebular,
        "redshift": fin(active_z),
        "log10_stellar_mass": stellar_mass,
        "log10_formed_mass": formed_mass,
        "sfr_msun_yr": sfr,
        "mass_weighted_age_gyr": mw_age,
        "ln_z": ln_z,
        "ln_z_err": ln_z_err,
        "chi2": fin(chi2) if chi2 is not None else None,
        "chi2_red": fin(chi2_red) if chi2_red is not None else None,
        "n_observations": len(obs_points),
        "posterior_summary": posterior_summary,
        "photometry": phot_rows,
        "spectrum": spec_rows,
    }


def _figure(res, png_path, plot_data=None):
    """Plot BAGPIPES SED model vs observed photometry/spectrum."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else res
    spec = src.get("spectrum") or []
    phot = src.get("photometry") or []

    fig, ax = plt.subplots(figsize=(7.2, 4.4), dpi=120)
    if spec:
        w = np.array([p["wave_obs_um"] for p in spec], dtype=float)
        f = np.array([p["flux_model_ujy"] for p in spec], dtype=float)
        ax.plot(w, np.maximum(f, 1e-6), color="#1f4e78", lw=1.4, label="BAGPIPES BC03+Cloudy SED")
        obs_pts = [p for p in spec if p.get("flux_obs_ujy") is not None]
        if obs_pts:
            wo = np.array([p["wave_obs_um"] for p in obs_pts], dtype=float)
            fo = np.array([p["flux_obs_ujy"] for p in obs_pts], dtype=float)
            eo = np.array([p["err_obs_ujy"] or 0.0 for p in obs_pts], dtype=float)
            ax.errorbar(wo, fo, yerr=eo, fmt="o", ms=3, color="#d95f02", alpha=0.8, label="Observed spectrum")

    if phot:
        fm = np.array([p["flux_model_ujy"] for p in phot if p["flux_model_ujy"] is not None], dtype=float)
        wpm = np.array([p["wave_um"] for p in phot if p["flux_model_ujy"] is not None], dtype=float)
        if wpm.size:
            ax.scatter(wpm, np.maximum(fm, 1e-6), marker="s", s=38, facecolor="none", edgecolor="#1f4e78", lw=1.3, label="Model photometry", zorder=4)
        obs_p = [p for p in phot if p.get("flux_obs_ujy") is not None]
        if obs_p:
            wpo = np.array([p["wave_um"] for p in obs_p], dtype=float)
            fpo = np.array([p["flux_obs_ujy"] for p in obs_p], dtype=float)
            epo = np.array([p["err_obs_ujy"] or 0.0 for p in obs_p], dtype=float)
            ax.errorbar(wpo, fpo, yerr=epo, fmt="o", ms=5, color="#d95f02", capsize=2.5, label="Observed photometry", zorder=5)

    ax.set_xscale("log")
    ax.set_yscale("log")
    ax.set_xlabel(r"Observed wavelength ($\mu\mathrm{m}$)")
    ax.set_ylabel(r"$F_\nu$ ($\mu\mathrm{Jy}$)")
    z_lbl = res.get("redshift")
    z_str = f"z={z_lbl:.3f}" if isinstance(z_lbl, (int, float)) else ""
    ax.set_title(f"BAGPIPES ({res['execution_mode']}, {res['sfh_model']}, {res['dust_law']}) {z_str}".strip())
    ax.legend(frameon=False, fontsize=8)
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_bagpipes(ctx, inputs, options):
    ctx.progress(None, "running BAGPIPES BC03 + Cloudy SPS")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("BC03 + Cloudy SED modeling", "bagpipes", res["bagpipes_version"], module="bagpipes")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "parameter", "label": "Parameter"},
        {"id": "unit", "label": "Unit"},
        {"id": "p16", "label": "16th pct"},
        {"id": "median", "label": "Median / Value"},
        {"id": "p84", "label": "84th pct"},
    ]
    rel = ctx.write_json(
        "summary.json",
        _table(sum_cols, [[r[c["id"]] for c in sum_cols] for r in res["posterior_summary"]]),
    )
    ctx.artifact("table", rel, "BAGPIPES stellar population parameters")

    phot_cols = [
        {"id": "band", "label": "Band"},
        {"id": "wave_um", "label": "$\\lambda_{\\rm eff}$", "unit": "um"},
        {"id": "flux_obs_ujy", "label": "$F_{\\nu,\\rm obs}$", "unit": "uJy"},
        {"id": "err_obs_ujy", "label": "$\\sigma(F_\\nu)$", "unit": "uJy"},
        {"id": "flux_model_ujy", "label": "$F_{\\nu,\\rm mod}$", "unit": "uJy"},
        {"id": "ab_mag_model", "label": "$m_{\\rm AB,mod}$", "unit": "mag"},
    ]
    rel = ctx.write_json(
        "photometry.json",
        _table(phot_cols, [[r[c["id"]] for c in phot_cols] for r in res["photometry"]]),
    )
    ctx.artifact("table", rel, "BAGPIPES model and observed photometry")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting BAGPIPES SED")
        try:
            _figure(res, ctx.out_dir / "sed.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/sed.png", "BAGPIPES SED model")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "bagpipes_version": res["bagpipes_version"],
        "execution_mode": res["execution_mode"],
        "redshift": res["redshift"],
        "log10_stellar_mass": res["log10_stellar_mass"],
        "sfr_msun_yr": res["sfr_msun_yr"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with bagpipes directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight BAGPIPES lab run with bagpipes directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json (for forward_model, matches artifacts/results.json).\n"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('mode =', res['execution_mode'], 'log10 M* =', res['log10_stellar_mass'])\n"
    )
