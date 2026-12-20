"""Prospector lab adapter: astro-prospector SpecModel, sedpy filters, and FSPS + dynesty SED modeling.

`preflight_fsps` and `compute` are self-contained (stdlib, numpy, astro-prospector, sedpy, and
optional fsps) so the exported `run.py` embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_fsps(require_fsps=False, sps_home=None):
    """Validate SPS_HOME and FSPS data files explicitly before touching SpecModel or fsps."""
    import os
    from pathlib import Path

    raw = os.environ.get("SPS_HOME") if sps_home is None else sps_home
    if raw is None or not str(raw).strip():
        msg = (
            "SPS_HOME is not set. Prospector FSPS stellar population synthesis "
            "(CSPSpecBasis / FastStepBasis) requires FSPS data files: set SPS_HOME to an "
            "FSPS data checkout (github.com/cconroy20/fsps) containing data/emlines_info.dat."
        )
        if require_fsps:
            raise FileNotFoundError(msg)
        return {"ok": False, "sps_home": None, "status": "unset", "reason": msg}

    sps_str = str(raw).strip()
    sps_path = Path(sps_str)
    if not sps_path.exists() or not sps_path.is_dir():
        raise FileNotFoundError(
            f"SPS_HOME ({sps_str!r}) does not exist or is not a directory. "
            "Point SPS_HOME to a valid FSPS data directory containing data/emlines_info.dat "
            "(or unset SPS_HOME to build SpecModel without FSPS spectral synthesis)."
        )

    emlines = sps_path / "data" / "emlines_info.dat"
    if not emlines.is_file():
        raise FileNotFoundError(
            f"SPS_HOME ({str(sps_path)!r}) is missing required FSPS file 'data/emlines_info.dat'. "
            "Verify your FSPS data installation before running Prospector."
        )

    missing_dirs = [d for d in ("SPECTRA", "ISOCHRONES") if not (sps_path / d).is_dir()]
    if missing_dirs:
        msg = (
            f"SPS_HOME ({str(sps_path)!r}) contains data/emlines_info.dat but is missing "
            f"FSPS data directories {missing_dirs} required for CSPSpecBasis/FastStepBasis."
        )
        if require_fsps:
            raise FileNotFoundError(msg)
        return {
            "ok": False,
            "sps_home": str(sps_path.resolve()),
            "status": "incomplete_data",
            "reason": msg,
        }

    return {
        "ok": True,
        "sps_home": str(sps_path.resolve()),
        "status": "ready",
        "reason": None,
    }


def compute(inputs, opt, log=print, _plot_data=None):
    """Build a Prospector SpecModel, evaluate SFH & sedpy filters, and optionally run FSPS/dynesty."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import tempfile
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import prospect
            from prospect.models import SpecModel, priors
            from prospect.models import transforms as ptransforms
            from prospect.models.templates import TemplateLibrary
            import sedpy.observate as sedpy_obs
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'astro-prospector' ('prospect') or 'astro-sedpy' ('sedpy'). "
            "Install the 'sed' managed environment (or run: pip install astro-prospector astro-sedpy)."
        ) from exc

    try:
        prosp_version = meta.version("astro-prospector")
    except Exception:
        prosp_version = str(getattr(prospect, "__version__", "installed"))
    try:
        sedpy_version = meta.version("astro-sedpy")
    except Exception:
        sedpy_version = str(getattr(sedpy_obs, "__version__", "installed"))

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
    if mode_req not in ("auto", "model_only", "sps_predict", "fit"):
        raise ValueError(
            f"Unsupported execution mode {mode_req!r}; expected auto, model_only, sps_predict, or fit"
        )

    sfh_model = str(opt.get("sfh_model", "continuity_leja19")).strip().lower()
    if sfh_model not in ("continuity_leja19", "parametric_sfh"):
        raise ValueError(
            f"Unsupported sfh_model {sfh_model!r}; expected continuity_leja19 or parametric_sfh"
        )

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    redshift = float(opt["redshift"])
    log_mass = float(opt["log_mass"])
    logzsol = float(opt["logzsol"])
    tage_gyr = float(opt.get("tage_gyr", 4.0))
    tau_gyr = float(opt.get("tau_gyr", 1.5))
    dust2 = float(opt["dust2"])
    add_neb = bool(opt.get("add_neb_emission", True))
    gas_logu = float(opt.get("gas_logu", -2.5))
    gas_logz = float(opt.get("gas_logz", logzsol))
    nlive_init = int(opt.get("nlive_init", 60))
    seed = int(opt.get("seed", 42))

    if not math.isfinite(redshift) or redshift <= 0.0 or redshift > 15.0:
        raise ValueError(f"redshift ({redshift}) must be finite and in (0, 15]")
    if not math.isfinite(log_mass) or log_mass < 4.0 or log_mass > 14.0:
        raise ValueError(f"log_mass ({log_mass}) must be finite and in [4, 14]")
    if not math.isfinite(logzsol) or logzsol < -3.0 or logzsol > 1.0:
        raise ValueError(f"logzsol ({logzsol}) must be finite and in [-3, 1]")
    if not math.isfinite(tage_gyr) or tage_gyr <= 0.0:
        raise ValueError(f"tage_gyr ({tage_gyr}) must be finite and > 0")
    if not math.isfinite(tau_gyr) or tau_gyr <= 0.0:
        raise ValueError(f"tau_gyr ({tau_gyr}) must be finite and > 0")
    if not math.isfinite(dust2) or dust2 < 0.0:
        raise ValueError(f"dust2 ({dust2}) must be finite and >= 0")
    if not math.isfinite(gas_logu) or gas_logu < -4.0 or gas_logu > -1.0:
        raise ValueError(f"gas_logu ({gas_logu}) must be finite and in [-4.0, -1.0]")
    if not math.isfinite(gas_logz) or gas_logz < -3.0 or gas_logz > 1.0:
        raise ValueError(f"gas_logz ({gas_logz}) must be finite and in [-3, 1]")
    if nlive_init < 20:
        raise ValueError(f"nlive_init ({nlive_init}) must be >= 20")
    if seed < 0:
        raise ValueError(f"seed ({seed}) must be >= 0")

    def _cosmic_age_gyr(z_val):
        om = 0.315
        ol = 0.685
        h0_inv = 977.79222168 / 67.4
        n_steps = 128
        a_max = 1.0 / (1.0 + max(0.0, float(z_val)))
        da = a_max / n_steps
        tot = sum(
            da / (((i + 0.5) * da) * math.sqrt(om / (((i + 0.5) * da) ** 3) + ol))
            for i in range(n_steps)
        )
        return max(0.15, h0_inv * tot)

    t_univ_gyr = _cosmic_age_gyr(redshift)
    if sfh_model == "parametric_sfh" and tage_gyr > t_univ_gyr:
        raise ValueError(
            f"tage_gyr ({tage_gyr:.3f} Gyr) exceeds cosmic age {t_univ_gyr:.3f} Gyr at z={redshift}"
        )

    # Parse optional photometry table
    obs_raw = inputs_map.get("observations")
    obs_points = []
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
                try:
                    float(parts[0])
                    is_hdr = False
                except ValueError:
                    try:
                        float(parts[1])
                        is_hdr = False
                    except ValueError:
                        is_hdr = True
                if is_hdr:
                    header_cols = [c.lower().replace("-", "_") for c in parts]
                    continue

            if header_cols is not None:
                if len(parts) != len(header_cols):
                    raise ValueError(
                        f"Row {line_no} has {len(parts)} columns, expected {len(header_cols)} from header"
                    )
                rmap = dict(zip(header_cols, parts))
                band_lbl = rmap.get("band") or rmap.get("filter") or rmap.get("name")
                w_key = next(
                    (k for k in ("wave_um", "lam_um", "wavelength_um", "wave_a", "lam_a", "wave", "wavelength") if k in rmap),
                    None,
                )
                f_key = next((k for k in ("flux_ujy", "fnu_ujy", "flux", "f_nu") if k in rmap), None)
                e_key = next((k for k in ("err_ujy", "flux_err_ujy", "err", "error", "flux_err") if k in rmap), None)
                fw_key = next((k for k in ("fwhm_um", "width_um", "fwhm_a") if k in rmap), None)
                if w_key is None or f_key is None:
                    raise ValueError("Headered observations table must include wavelength and flux columns")
                try:
                    w_raw = float(rmap[w_key])
                    f_val = float(rmap[f_key])
                    e_val = float(rmap[e_key]) if e_key is not None else max(0.05 * abs(f_val), 1e-3)
                    fw_raw = float(rmap[fw_key]) if fw_key is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
                w_is_angstrom = w_key.endswith("_a")
                w_is_micron = w_key.endswith("_um")
                fw_is_angstrom = fw_key is not None and fw_key.endswith("_a")
            else:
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
        if len(obs_points) < 2:
            raise ValueError("Photometry table needs at least 2 bands for Prospector")

        median_w = float(np.median([p["w_raw"] for p in obs_points]))
        has_unit_col = any(p["w_is_angstrom"] or p["w_is_micron"] for p in obs_points)
        assume_angstrom = any(p["w_is_angstrom"] for p in obs_points) or (not has_unit_col and median_w > 100.0)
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

    if mode_req == "fit" and not obs_points:
        raise ValueError(
            "Bayesian fit mode requires a photometry observations table. "
            "Upload a CSV/ASCII table, select the example, or choose mode='auto' / 'sps_predict'."
        )

    require_fsps = mode_req in ("sps_predict", "fit")
    fsps_pf = preflight_fsps(require_fsps=require_fsps)
    np.random.seed(seed)

    # Build Prospector model parameters WITHOUT ever using `key in TemplateLibrary`
    # (TemplateLibrary in astro-prospector 1.4.1 has no __contains__, so `in` triggers KeyError(0)).
    template_key = "continuity_sfh" if sfh_model == "continuity_leja19" else "parametric_sfh"
    try:
        model_params = TemplateLibrary[template_key]
    except (KeyError, IndexError) as exc:
        raise RuntimeError(f"Prospector TemplateLibrary missing template {template_key!r}") from exc

    if add_neb:
        try:
            neb_params = TemplateLibrary["nebular"]
        except (KeyError, IndexError) as exc:
            raise RuntimeError("Prospector TemplateLibrary missing template 'nebular'") from exc
        model_params.update(neb_params)
        if "gas_logu" in model_params:
            model_params["gas_logu"]["init"] = gas_logu
        if "gas_logz" in model_params:
            model_params["gas_logz"].pop("depends_on", None)
            model_params["gas_logz"]["init"] = gas_logz

    if "zred" in model_params:
        model_params["zred"]["init"] = redshift
    if "logmass" in model_params:
        model_params["logmass"]["init"] = log_mass
    if "mass" in model_params:
        model_params["mass"]["init"] = 10.0 ** log_mass
    if "logzsol" in model_params:
        model_params["logzsol"]["init"] = logzsol
    if "dust2" in model_params:
        model_params["dust2"]["init"] = dust2

    if sfh_model == "continuity_leja19":
        # Configure 5-bin Leja+19 agebins bounded by cosmic age at redshift
        log_tmax = max(8.5, math.log10(t_univ_gyr * 1.0e9))
        edges = np.linspace(7.5, log_tmax, 5)
        agebins = np.column_stack(
            [np.concatenate([[0.0], edges[:-1]]), edges]
        )
        if "agebins" in model_params:
            model_params["agebins"]["init"] = agebins
            model_params["agebins"]["N"] = int(agebins.shape[0])
        if "mass" in model_params:
            model_params["mass"]["N"] = int(agebins.shape[0])
        if "logsfr_ratios" in model_params:
            n_ratios = int(agebins.shape[0]) - 1
            model_params["logsfr_ratios"]["N"] = n_ratios
            model_params["logsfr_ratios"]["init"] = np.zeros(n_ratios, dtype=float)
            if hasattr(priors, "StudentT"):
                model_params["logsfr_ratios"]["prior"] = priors.StudentT(
                    mean=np.zeros(n_ratios, dtype=float),
                    scale=np.full(n_ratios, 0.3, dtype=float),
                    df=np.full(n_ratios, 2.0, dtype=float),
                )
    else:
        if "tage" in model_params:
            model_params["tage"]["init"] = tage_gyr
        if "tau" in model_params:
            model_params["tau"]["init"] = tau_gyr

    # Instantiate SpecModel safely: if SPS_HOME is unset in model-only/auto mode, stage a
    # temporary empty directory solely during __init__ and immediately restore os.environ.
    if fsps_pf["sps_home"] is not None:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            model = SpecModel(model_params)
    else:
        with tempfile.TemporaryDirectory(prefix="cgs-prospector-no-fsps-") as empty_sps:
            old_sps = os.environ.get("SPS_HOME")
            os.environ["SPS_HOME"] = empty_sps
            try:
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    model = SpecModel(model_params)
            finally:
                if old_sps is None:
                    os.environ.pop("SPS_HOME", None)
                else:
                    os.environ["SPS_HOME"] = old_sps

    model.set_parameters(model.theta)
    free_params = [str(p) for p in model.free_params]
    theta_vec = [fin(x) for x in np.asarray(model.theta, dtype=float).ravel()]
    ln_prior = fin(float(np.sum(np.asarray(model.prior_product(model.theta), dtype=float))))

    # Compute SFH bin table via prospect.models.transforms
    sfh_rows = []
    if sfh_model == "continuity_leja19":
        agebins_arr = np.asarray(model.params["agebins"], dtype=float)
        ratios_arr = np.asarray(model.params["logsfr_ratios"], dtype=float)
        masses_arr = np.asarray(
            ptransforms.logsfr_ratios_to_masses(
                logmass=log_mass,
                logsfr_ratios=ratios_arr,
                agebins=agebins_arr,
            ),
            dtype=float,
        ).ravel()
        for b_idx, ((lo_log, hi_log), m_bin) in enumerate(zip(agebins_arr, masses_arr), start=1):
            dt_yr = max(1.0, (10.0 ** float(hi_log)) - (10.0 ** float(lo_log)))
            sfh_rows.append({
                "bin": b_idx,
                "log_age_min_yr": round(float(lo_log), 4),
                "log_age_max_yr": round(float(hi_log), 4),
                "mass_msun": fin(round(float(m_bin), 2)),
                "sfr_msun_yr": fin(round(float(m_bin) / dt_yr, 5)),
            })
    else:
        n_b = 5
        edges_gyr = np.linspace(0.0, tage_gyr, n_b + 1)
        m_tot = 10.0 ** log_mass
        # Delayed-tau SFR(t) ~ t_lookforward * exp(-t_lookforward / tau) normalized to m_tot
        t_grid = np.linspace(0.0, tage_gyr, 200)
        sfr_raw = (tage_gyr - t_grid) * np.exp(-(tage_gyr - t_grid) / max(tau_gyr, 1e-4))
        trapz_fn = getattr(np, "trapezoid", None) or getattr(np, "trapz")
        norm = max(float(trapz_fn(sfr_raw, t_grid * 1.0e9)), 1.0e-12)
        for b_idx in range(n_b):
            t0, t1 = float(edges_gyr[b_idx]), float(edges_gyr[b_idx + 1])
            sub = np.linspace(t0, t1, 40)
            s_sub = (tage_gyr - sub) * np.exp(-(tage_gyr - sub) / max(tau_gyr, 1e-4))
            m_bin = m_tot * float(trapz_fn(s_sub, sub * 1.0e9)) / norm
            dt_yr = max(1.0, (t1 - t0) * 1.0e9)
            sfh_rows.append({
                "bin": b_idx + 1,
                "log_age_min_yr": round(math.log10(max(t0 * 1.0e9, 1.0)), 4),
                "log_age_max_yr": round(math.log10(max(t1 * 1.0e9, 10.0)), 4),
                "mass_msun": fin(round(m_bin, 2)),
                "sfr_msun_yr": fin(round(m_bin / dt_yr, 5)),
            })

    # Load real sedpy filters
    default_bands = [
        ("sdss_u0", 0.355, 0.056),
        ("sdss_g0", 0.477, 0.138),
        ("sdss_r0", 0.623, 0.137),
        ("sdss_i0", 0.762, 0.153),
        ("sdss_z0", 0.913, 0.137),
        ("twomass_J", 1.235, 0.162),
        ("twomass_H", 1.662, 0.251),
        ("twomass_Ks", 2.159, 0.262),
    ]
    filter_specs = (
        obs_points
        if obs_points
        else [{"band": b, "wave_um": w, "fwhm_um": fw, "wave_a": w * 1.0e4, "flux_ujy": None, "err_ujy": None} for b, w, fw in default_bands]
    )
    sedpy_filters = []
    for fs in filter_specs:
        flt = None
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                flt = sedpy_obs.load_filters([fs["band"]])[0]
        except Exception:
            lam_a = fs["wave_a"]
            half_w = 0.5 * fs["fwhm_um"] * 1.0e4
            w_grid = np.linspace(max(100.0, lam_a - half_w), lam_a + half_w, 32)
            flt = sedpy_obs.Filter(data=(w_grid, np.ones_like(w_grid)), nick=fs["band"])
        sedpy_filters.append(flt)

    # Run FSPS (+ optional dynesty fit) when SPS_HOME is ready and mode != 'model_only'
    fsps_sps_executed = False
    fsps_version = None
    fsps_note = fsps_pf["reason"]
    execution_mode = "model_only"
    mfrac = None
    chi2 = None
    chi2_red = None
    ln_z = None
    phot_rows = []
    spec_rows = []
    warnings = []
    maggies_to_ujy = 3.631e9
    c_ang_s = 2.99792458e18

    if fsps_pf["ok"] and mode_req != "model_only":
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import fsps as fsps_mod
                from prospect.sources import CSPSpecBasis, FastStepBasis

                fsps_version = meta.version("fsps")
                sps = (
                    FastStepBasis(zcontinuous=1)
                    if sfh_model == "continuity_leja19"
                    else CSPSpecBasis(zcontinuous=1)
                )
        except Exception as exc:
            if require_fsps:
                raise RuntimeError(f"FSPS source initialization failed: {exc}") from exc
            fsps_note = f"FSPS source initialization failed: {exc}"
            sps = None

        if sps is not None:
            maggies_obs = (
                np.asarray([p["flux_ujy"] / maggies_to_ujy for p in obs_points], dtype=float)
                if obs_points
                else np.ones(len(sedpy_filters), dtype=float)
            )
            maggies_unc = (
                np.asarray([p["err_ujy"] / maggies_to_ujy for p in obs_points], dtype=float)
                if obs_points
                else np.full(len(sedpy_filters), 0.1, dtype=float)
            )
            obs_dict = {
                "filters": sedpy_filters,
                "wavelength": None,
                "maggies": maggies_obs,
                "maggies_unc": maggies_unc,
                "phot_mask": np.ones(len(sedpy_filters), dtype=bool),
                "spectrum": None,
                "unc": None,
                "mask": None,
            }

            run_fit = mode_req == "fit" or (mode_req == "auto" and bool(obs_points))
            active_theta = np.asarray(model.theta, dtype=float).copy()
            if run_fit:
                from prospect.fitting import fit_model

                log(
                    f"prospector {prosp_version} (fsps {fsps_version}): running dynesty fit "
                    f"(sfh={sfh_model}, n_obs={len(obs_points)}, nlive_init={nlive_init})"
                )
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    output = fit_model(
                        obs_dict,
                        model,
                        sps,
                        optimize=False,
                        emcee=False,
                        dynesty=True,
                        nested_nlive_init=nlive_init,
                        nested_nlive_batch=max(20, nlive_init // 2),
                        nested_dlogz_init=0.2,
                        nested_maxcall=max(2000, nlive_init * 40),
                        verbose=False,
                        print_progress=False,
                    )
                sampling = output.get("sampling", (None, None))
                dyn_res = sampling[0] if isinstance(sampling, (tuple, list)) and len(sampling) > 0 else None
                if dyn_res is not None:
                    logz_arr = dyn_res.get("logz")
                    if logz_arr is not None and len(logz_arr) > 0:
                        ln_z = fin(float(logz_arr[-1]))
                    samples = np.asarray(dyn_res.get("samples", []), dtype=float)
                    logwt = np.asarray(dyn_res.get("logwt", []), dtype=float)
                    if samples.ndim == 2 and samples.shape[0] > 0 and logwt.size == samples.shape[0]:
                        wts = np.exp(logwt - np.max(logwt))
                        wts /= np.sum(wts)
                        active_theta = np.sum(samples * wts[:, None], axis=0)
                        theta_vec = [fin(x) for x in active_theta]
                execution_mode = "fit"
            else:
                log(
                    f"prospector {prosp_version} (fsps {fsps_version}): running FSPS model.predict "
                    f"(sfh={sfh_model}, z={redshift:.3f})"
                )
                execution_mode = "sps_predict"

            obs_wave_grid = np.geomspace(1200.0, 40000.0, 180) * (1.0 + redshift)
            obs_dict["wavelength"] = obs_wave_grid
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                spec_pred, phot_pred, mfrac_val = model.predict(active_theta, obs=obs_dict, sps=sps)
            fsps_sps_executed = True
            fsps_note = f"FSPS {fsps_version} executed via {type(sps).__name__}"
            mfrac = fin(mfrac_val)

            phot_arr = np.asarray(phot_pred, dtype=float).ravel() if phot_pred is not None else np.empty(0)
            diffs = []
            for idx, (fs, flt) in enumerate(zip(filter_specs, sedpy_filters)):
                f_mod_ujy = fin(float(phot_arr[idx]) * maggies_to_ujy) if idx < phot_arr.size else None
                f_obs = fin(fs.get("flux_ujy"))
                e_obs = fin(fs.get("err_ujy"))
                ab_mag = fin(-2.5 * math.log10(f_mod_ujy) + 23.9) if (f_mod_ujy is not None and f_mod_ujy > 1.0e-12) else None
                phot_rows.append({
                    "band": fs["band"],
                    "wave_um": round(float(getattr(flt, "wave_effective", fs["wave_a"])) * 1.0e-4, 5),
                    "flux_obs_ujy": round(f_obs, 6) if f_obs is not None else None,
                    "err_obs_ujy": round(e_obs, 6) if e_obs is not None else None,
                    "flux_model_ujy": round(f_mod_ujy, 6) if f_mod_ujy is not None else None,
                    "ab_mag_model": round(ab_mag, 4) if ab_mag is not None else None,
                })
                if f_obs is not None and f_mod_ujy is not None and e_obs is not None and e_obs > 0.0:
                    diffs.append(((f_obs - f_mod_ujy) / e_obs) ** 2)
            if diffs:
                chi2 = fin(sum(diffs))
                dof = len(diffs) - (len(free_params) if run_fit else 0)
                chi2_red = fin(chi2 / dof) if (chi2 is not None and dof > 0) else None

            if spec_pred is not None:
                spec_arr = np.asarray(spec_pred, dtype=float).ravel()
                for w_a, f_mag in zip(obs_wave_grid, spec_arr):
                    f_ujy = max(0.0, float(f_mag) * maggies_to_ujy) if math.isfinite(float(f_mag)) else 0.0
                    spec_rows.append({
                        "wave_obs_um": round(float(w_a) * 1.0e-4, 5),
                        "flux_model_ujy": round(f_ujy, 6),
                    })
            _ = fsps_mod
            _ = c_ang_s

    if not fsps_sps_executed:
        if fsps_note:
            warnings.append(fsps_note)
            log(f"prospector {prosp_version}: {fsps_note}")
        for fs, flt in zip(filter_specs, sedpy_filters):
            f_obs = fin(fs.get("flux_ujy"))
            e_obs = fin(fs.get("err_ujy"))
            phot_rows.append({
                "band": fs["band"],
                "wave_um": round(float(getattr(flt, "wave_effective", fs["wave_a"])) * 1.0e-4, 5),
                "flux_obs_ujy": round(f_obs, 6) if f_obs is not None else None,
                "err_obs_ujy": round(e_obs, 6) if e_obs is not None else None,
                "flux_model_ujy": None,
                "ab_mag_model": None,
            })

    if _plot_data is not None:
        _plot_data["sfh_bins"] = sfh_rows
        _plot_data["photometry"] = phot_rows
        _plot_data["spectrum"] = spec_rows
        _plot_data["redshift"] = redshift

    return {
        "prospector_version": prosp_version,
        "sedpy_version": sedpy_version,
        "fsps_version": fsps_version,
        "execution_mode": execution_mode,
        "template": template_key,
        "sfh_model": sfh_model,
        "redshift": fin(redshift),
        "log_mass": fin(log_mass),
        "logzsol": fin(logzsol),
        "dust2": fin(dust2),
        "add_neb_emission": add_neb,
        "free_params": free_params,
        "theta": theta_vec,
        "ln_prior": ln_prior,
        "ln_z": ln_z,
        "chi2": chi2,
        "chi2_red": chi2_red,
        "mfrac": mfrac,
        "fsps_preflight": fsps_pf,
        "fsps_sps_executed": fsps_sps_executed,
        "fsps_note": fsps_note,
        "sedpy_filters_loaded": len(sedpy_filters),
        "n_observations": len(obs_points),
        "warnings": warnings,
        "sfh_bins": sfh_rows,
        "photometry": phot_rows,
        "spectrum": spec_rows,
    }


def _figure(res, png_path, plot_data=None):
    """Plot Prospector SFH bins and SED photometry/spectrum."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else res
    sfh = src.get("sfh_bins") or []
    phot = src.get("photometry") or []
    spec = src.get("spectrum") or []

    fig, (ax_sfh, ax_sed) = plt.subplots(1, 2, figsize=(10.2, 4.2), dpi=120)

    if sfh:
        edges = [sfh[0]["log_age_min_yr"]] + [b["log_age_max_yr"] for b in sfh]
        sfrs = [max(b["sfr_msun_yr"] or 0.0, 1e-6) for b in sfh]
        ax_sfh.stairs(sfrs, edges, color="#1f4e78", lw=1.8, fill=True, alpha=0.2)
        ax_sfh.stairs(sfrs, edges, color="#1f4e78", lw=1.8)
        ax_sfh.set_yscale("log")
        ax_sfh.set_xlabel(r"$\log_{10}(\mathrm{Lookback\ Age / yr})$")
        ax_sfh.set_ylabel(r"$\mathrm{SFR}\ (M_\odot\,\mathrm{yr}^{-1})$")
    ax_sfh.set_title(f"Prospector SFH ({res['sfh_model']})")

    has_sed_pts = False
    if spec:
        w = np.array([p["wave_obs_um"] for p in spec], dtype=float)
        f = np.array([p["flux_model_ujy"] for p in spec], dtype=float)
        ax_sed.plot(w, np.maximum(f, 1e-6), color="#1f4e78", lw=1.4, label="FSPS SED model")
        has_sed_pts = True
    mod_p = [p for p in phot if p.get("flux_model_ujy") is not None]
    if mod_p:
        ax_sed.scatter(
            [p["wave_um"] for p in mod_p],
            [max(p["flux_model_ujy"], 1e-6) for p in mod_p],
            marker="s",
            s=36,
            facecolor="none",
            edgecolor="#1f4e78",
            lw=1.3,
            label="Model photometry",
        )
        has_sed_pts = True
    obs_p = [p for p in phot if p.get("flux_obs_ujy") is not None]
    if obs_p:
        ax_sed.errorbar(
            [p["wave_um"] for p in obs_p],
            [max(p["flux_obs_ujy"], 1e-6) for p in obs_p],
            yerr=[p["err_obs_ujy"] or 0.0 for p in obs_p],
            fmt="o",
            ms=5,
            color="#d95f02",
            capsize=2.5,
            label="Observed photometry",
        )
        has_sed_pts = True

    if has_sed_pts:
        ax_sed.set_xscale("log")
        ax_sed.set_yscale("log")
        ax_sed.set_xlabel(r"Observed wavelength ($\mu\mathrm{m}$)")
        ax_sed.set_ylabel(r"$F_\nu$ ($\mu\mathrm{Jy}$)")
        ax_sed.legend(frameon=False, fontsize=8)
    else:
        ax_sed.text(
            0.5,
            0.5,
            f"sedpy filters loaded: {res['sedpy_filters_loaded']}\n(FSPS skipped: SPS_HOME unset)",
            ha="center",
            va="center",
            fontsize=9,
        )
    ax_sed.set_title(f"Prospector SED (z={res['redshift']:.2f}, {res['execution_mode']})")

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_prospector(ctx, inputs, options):
    ctx.progress(None, "running Prospector preflight and SpecModel")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("stellar population & SED modeling", "astro-prospector", res["prospector_version"], module="prospect")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
    ]
    sum_rows = [
        ["Execution mode", res["execution_mode"]],
        ["Template", res["template"]],
        ["SFH model", res["sfh_model"]],
        ["Redshift z", res["redshift"]],
        ["log10(M_* / M_sun)", res["log_mass"]],
        ["log10(Z / Z_sun)", res["logzsol"]],
        ["dust2", res["dust2"]],
        ["ln(prior)", res["ln_prior"]],
        ["FSPS executed", res["fsps_sps_executed"]],
        ["FSPS status", res["fsps_preflight"]["status"]],
        ["sedpy filters", res["sedpy_filters_loaded"]],
        ["Surviving mass frac", res["mfrac"]],
        ["ln(Z)", res["ln_z"]],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "Prospector model summary")

    sfh_cols = [
        {"id": "bin", "label": "Bin"},
        {"id": "log_age_min_yr", "label": "$\\log t_{\\min}$", "unit": "yr"},
        {"id": "log_age_max_yr", "label": "$\\log t_{\\max}$", "unit": "yr"},
        {"id": "mass_msun", "label": "Mass", "unit": "Msun"},
        {"id": "sfr_msun_yr", "label": "SFR", "unit": "Msun/yr"},
    ]
    rel = ctx.write_json(
        "sfh.json",
        _table(sfh_cols, [[r[c["id"]] for c in sfh_cols] for r in res["sfh_bins"]]),
    )
    ctx.artifact("table", rel, "Prospector SFH bins")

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
    ctx.artifact("table", rel, "Prospector photometry & sedpy filters")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting Prospector SFH & SED")
        try:
            _figure(res, ctx.out_dir / "sed.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/sed.png", "Prospector SFH & SED")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "prospector_version": res["prospector_version"],
        "execution_mode": res["execution_mode"],
        "template": res["template"],
        "fsps_sps_executed": res["fsps_sps_executed"],
        "sedpy_filters_loaded": res["sedpy_filters_loaded"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with astro-prospector directly (no HaloSight import)."""
    pf_src = inspect.getsource(preflight_fsps)
    comp_src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Prospector lab run with astro-prospector directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{pf_src}\n\n\n"
        f"{comp_src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('mode =', res['execution_mode'], 'fsps_executed =', res['fsps_sps_executed'])\n"
    )
