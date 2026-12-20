"""emcee / dynesty lab adapter: Bayesian MCMC & nested sampling for astrophysical models.

`compute` is the whole science path and imports only stdlib, numpy, emcee, and dynesty.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run emcee EnsembleSampler and/or dynesty NestedSampler on uploaded or synthetic data."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import warnings
    import numpy as np

    sampler_choice = str(opt.get("sampler", "both")).strip().lower()
    if sampler_choice not in ("both", "emcee", "dynesty"):
        raise ValueError(f"Unsupported sampler {sampler_choice!r}; expected 'both', 'emcee', or 'dynesty'")

    model_name = str(opt.get("model", "exoplanet_rv")).strip().lower()
    if model_name not in ("exoplanet_rv", "galaxy_rotation", "schechter_lf", "powerlaw_sed"):
        raise ValueError(
            f"Unsupported model {model_name!r}; expected exoplanet_rv, galaxy_rotation, schechter_lf, or powerlaw_sed"
        )

    n_walkers = int(opt.get("n_walkers", 16))
    n_steps = int(opt.get("n_steps", 180))
    burn_frac = float(opt.get("burn_frac", 0.33))
    n_live = int(opt.get("n_live", 80))
    dlogz = float(opt.get("dlogz", 0.3))
    snr_synth = float(opt.get("snr_synthetic", 15.0))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("burn_frac", burn_frac),
        ("dlogz", dlogz),
        ("snr_synthetic", snr_synth),
    ):
        if not math.isfinite(val):
            raise ValueError(f"emcee/dynesty parameter {pname!r} must be finite")

    if n_walkers < 8 or n_walkers > 64:
        raise ValueError(f"n_walkers ({n_walkers}) must be within [8, 64]")
    if n_steps < 40 or n_steps > 1000:
        raise ValueError(f"n_steps ({n_steps}) must be within [40, 1000]")
    if burn_frac < 0.1 or burn_frac > 0.75:
        raise ValueError(f"burn_frac ({burn_frac}) must be within [0.1, 0.75]")
    if n_live < 25 or n_live > 300:
        raise ValueError(f"n_live ({n_live}) must be within [25, 300]")
    if dlogz < 0.05 or dlogz > 2.0:
        raise ValueError(f"dlogz ({dlogz}) must be within [0.05, 2.0]")
    if snr_synth < 3.0 or snr_synth > 200.0:
        raise ValueError(f"snr_synthetic ({snr_synth}) must be within [3.0, 200.0]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")
    if seed < 0 or seed > 2_147_483_647:
        raise ValueError(f"seed ({seed}) must be within [0, 2147483647]")

    quiet = io.StringIO()
    emcee_mod = None
    dynesty_mod = None
    emcee_version = None
    dynesty_version = None

    if sampler_choice in ("both", "emcee"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import emcee as emcee_mod
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'emcee'. Install the 'cgm' managed environment "
                "(or run: pip install emcee dynesty)."
            ) from exc
        try:
            emcee_version = meta.version("emcee")
        except Exception:
            emcee_version = str(getattr(emcee_mod, "__version__", "installed"))

    if sampler_choice in ("both", "dynesty"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import dynesty as dynesty_mod
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'dynesty'. Install the 'cgm' managed environment "
                "(or run: pip install emcee dynesty)."
            ) from exc
        try:
            dynesty_version = meta.version("dynesty")
        except Exception:
            dynesty_version = str(getattr(dynesty_mod, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"data_table": str(inputs)}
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

    def _read_confined_bytes(raw_path, allowed_exts, max_bytes, label):
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise ValueError(f"{label} path must be a non-empty valid file path")
        p = Path(raw_str)
        allowed_roots_opt = opt.get("allowed_roots")
        env_root = os.environ.get("CGS_LAB_INPUT_ROOT", "").strip()
        roots = []
        if isinstance(allowed_roots_opt, (list, tuple)):
            roots.extend(Path(str(r)).resolve() for r in allowed_roots_opt if str(r).strip())
        elif isinstance(allowed_roots_opt, str) and allowed_roots_opt.strip():
            roots.append(Path(allowed_roots_opt.strip()).resolve())
        if env_root:
            roots.append(Path(env_root).resolve())

        if not p.is_absolute() and not roots:
            cwd_res = Path.cwd().resolve()
            try:
                resolved = (cwd_res / p).resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} not found: {p}") from exc
            if not resolved.is_relative_to(cwd_res):
                raise ValueError(f"{label} path {raw_str!r} escapes working directory")
        else:
            try:
                resolved = p.resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} not found: {p}") from exc

        if roots and not any(resolved.is_relative_to(r) for r in roots):
            raise ValueError(f"{label} path {p.name!r} is outside allowed input roots")
        if not roots:
            cur = p if p.is_absolute() else (Path.cwd().resolve() / p)
            for anc in (cur, *cur.parents):
                if anc == anc.parent:
                    break
                if anc.is_symlink():
                    anc_res = anc.resolve(strict=True)
                    anc_par_res = anc.parent.resolve(strict=True)
                    if not anc_res.is_relative_to(anc_par_res):
                        raise ValueError(f"{label} symlink {anc.name!r} escapes its parent directory")

        if resolved.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {resolved.suffix!r})"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(resolved, flags)
        except OSError as exc:
            raise ValueError(f"{label} {p.name!r} could not be opened: {exc}") from exc
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
            with os.fdopen(fd, "rb") as fh:
                fd = -1
                raw_bytes = fh.read(max_bytes + 1)
        finally:
            if fd >= 0:
                os.close(fd)

        if not raw_bytes:
            raise ValueError(f"{label} {p.name!r} is empty")
        if len(raw_bytes) > max_bytes:
            raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        return resolved.name, raw_bytes

    def _parse_data_table(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        xs, ys, errs = [], [], []
        for line_no, raw_line in enumerate(raw_text.splitlines(), start=1):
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
            if not xs and header is None:
                try:
                    float(parts[0])
                    is_hdr = False
                except ValueError:
                    is_hdr = True
                if is_hdr:
                    header = [c.lower().replace("-", "_") for c in parts]
                    continue
            if header is not None:
                if len(parts) != len(header):
                    raise ValueError(f"Data table row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                xk = next((k for k in ("x", "t", "time", "r_kpc", "mag", "log_lambda") if k in rmap), None)
                yk = next((k for k in ("y", "y_obs", "rv", "v_circ", "log_phi", "log_flux", "flux") if k in rmap), None)
                if xk is None or yk is None:
                    raise ValueError("Data table header must contain x and y (or y_obs) columns")
                ek = next((k for k in ("y_err", "err", "sigma", "error") if k in rmap), None)
                try:
                    xv = float(rmap[xk])
                    yv = float(rmap[yk])
                    ev = float(rmap[ek]) if ek is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            else:
                try:
                    xv = float(parts[0])
                    yv = float(parts[1])
                    ev = float(parts[2]) if len(parts) >= 3 else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            if not (math.isfinite(xv) and math.isfinite(yv)):
                raise ValueError(f"Row {line_no} contains non-finite x or y")
            if ev is not None and (not math.isfinite(ev) or ev <= 0.0):
                raise ValueError(f"Row {line_no} has invalid y_err={ev}")
            xs.append(xv)
            ys.append(yv)
            errs.append(ev)
        if len(xs) < 4:
            raise ValueError(f"Data table must contain at least 4 valid rows (got {len(xs)})")
        x_arr = np.asarray(xs, dtype=float)
        y_arr = np.asarray(ys, dtype=float)
        has_err = [e is not None for e in errs]
        if any(has_err) and not all(has_err):
            raise ValueError("Data table mixes rows with and without y_err; provide y_err on every row or omit it")
        if all(has_err):
            e_arr = np.asarray(errs, dtype=float)
        else:
            span = max(float(np.std(y_arr)), 1.0e-3)
            e_arr = np.full_like(y_arr, 0.08 * span)
        return x_arr, y_arr, e_arr

    # Forward model specifications and astrophysical priors
    log10_04_ln10 = -0.03572431997257432
    g_kpc_kms2_msun = 4.30091727003628e-6
    rho_crit_msun_kpc3 = 277.536627 * (0.6736 ** 2)
    hc_over_k_um_k = 14387.76877

    model_specs = {
        "exoplanet_rv": {
            "names": ["K_amp_ms", "period_days", "phase_rad"],
            "truth": [42.0, 14.5, 0.75],
            "lo": [5.0, 4.0, -math.pi],
            "hi": [120.0, 40.0, math.pi],
            "x_grid": np.linspace(0.0, 22.0, 18),
            "x_label": "Time (days)",
            "y_label": "Radial Velocity (m/s)",
        },
        "galaxy_rotation": {
            "names": ["log10_m200_msun", "c200", "v_disk_kms"],
            "truth": [11.9, 10.5, 145.0],
            "lo": [10.5, 3.0, 40.0],
            "hi": [13.2, 25.0, 280.0],
            "x_grid": np.linspace(1.0, 30.0, 18),
            "x_label": "Radius r (kpc)",
            "y_label": "Circular Velocity v_c (km/s)",
        },
        "schechter_lf": {
            "names": ["log10_phi_star", "m_star_mag", "alpha_faint"],
            "truth": [-2.35, -20.8, -1.22],
            "lo": [-4.0, -22.5, -2.0],
            "hi": [-1.0, -19.0, -0.4],
            "x_grid": np.linspace(-22.5, -17.0, 16),
            "x_label": "Absolute Magnitude M",
            "y_label": "log10 Phi(M) (Mpc^-3 mag^-1)",
        },
        "powerlaw_sed": {
            "names": ["alpha_pl", "t_dust_k", "log10_dust_scale"],
            "truth": [-0.85, 38.0, 0.25],
            "lo": [-2.5, 15.0, -1.5],
            "hi": [0.5, 85.0, 2.0],
            "x_grid": np.linspace(-0.4, 2.6, 18),
            "x_label": "log10(lambda / um)",
            "y_label": "log10(Flux)",
        },
    }

    def _eval_model(mname, x_vals, theta):
        if mname == "exoplanet_rv":
            k_amp, period, phase = float(theta[0]), max(float(theta[1]), 0.2), float(theta[2])
            return k_amp * np.sin((2.0 * math.pi / period) * x_vals + phase)
        if mname == "galaxy_rotation":
            r_kpc = np.maximum(x_vals, 0.2)
            m200 = 10.0 ** float(theta[0])
            c200 = max(float(theta[1]), 1.0)
            v_disk = max(float(theta[2]), 0.0)
            r200 = (3.0 * m200 / (4.0 * math.pi * 200.0 * rho_crit_msun_kpc3)) ** (1.0 / 3.0)
            cu = c200 * np.maximum(r_kpc / max(r200, 1.0), 1.0e-4)
            f_cu = np.log1p(cu) - cu / (1.0 + cu)
            f_c = max(math.log1p(c200) - c200 / (1.0 + c200), 1.0e-9)
            v_nfw_sq = (g_kpc_kms2_msun * m200 / r_kpc) * f_cu / f_c
            y_r = r_kpc / 3.2
            s_ = np.sqrt(1.0 + 0.55 * y_r * y_r)
            disk_shape = (y_r / (s_ * np.sqrt(s_))) * 1.48
            return np.sqrt(np.maximum(v_nfw_sq, 0.0) + (v_disk * disk_shape) ** 2)
        if mname == "schechter_lf":
            dm = 0.4 * (float(theta[1]) - x_vals)
            l_ratio = 10.0 ** np.clip(dm, -6.0, 2.5)
            return log10_04_ln10 + float(theta[0]) + dm * (float(theta[2]) + 1.0) - l_ratio / math.log(10.0)
        lam_um = 10.0 ** x_vals
        pl = 1.2 * (lam_um ** float(theta[0]))
        exponent = np.clip(hc_over_k_um_k / (lam_um * max(float(theta[1]), 5.0)), 1.0e-3, 180.0)
        bb = ((100.0 / lam_um) ** 4.8) / np.maximum(np.expm1(exponent), 1.0e-30)
        return np.log10(np.maximum(pl + (10.0 ** float(theta[2])) * 0.85 * bb, 1.0e-12))

    spec = model_specs[model_name]
    param_names = spec["names"]
    lo = np.asarray(spec["lo"], dtype=float)
    hi = np.asarray(spec["hi"], dtype=float)
    truth = np.asarray(spec["truth"], dtype=float)
    ndim = len(param_names)

    def _decode_utf8(raw_bytes, label):
        try:
            return raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{label} must be UTF-8 encoded text: {exc}") from exc

    rng = np.random.default_rng(seed)
    data_raw = inputs_map.get("data_table")
    if data_raw is not None and str(data_raw).strip():
        fname, raw_bytes = _read_confined_bytes(data_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Data table")
        x_obs, y_obs, y_err = _parse_data_table(_decode_utf8(raw_bytes, "Data table"))
        input_source = fname
        is_synthetic = False
    else:
        x_obs = spec["x_grid"].copy()
        y_clean = _eval_model(model_name, x_obs, truth)
        scale_y = max(float(np.ptp(y_clean)), float(np.max(np.abs(y_clean))), 1.0)
        sigma = scale_y / snr_synth
        y_err = np.full_like(x_obs, sigma)
        y_obs = y_clean + rng.normal(0.0, sigma, size=x_obs.shape)
        input_source = f"synthetic_{model_name}"
        is_synthetic = True

    n_data = int(len(x_obs))
    dof = max(1, n_data - ndim)
    log_like_norm = -float(np.sum(np.log(math.sqrt(2.0 * math.pi) * y_err)))

    def _log_like(theta):
        pred = _eval_model(model_name, x_obs, theta)
        chi2 = float(np.sum(((y_obs - pred) / y_err) ** 2))
        if not math.isfinite(chi2):
            return -np.inf
        return -0.5 * chi2 + log_like_norm

    def _log_prob(theta):
        if np.any(theta < lo) or np.any(theta > hi):
            return -np.inf
        return _log_like(theta)

    def _split_rhat(chain_3d):
        # chain_3d shape: (n_steps_kept, n_walkers, ndim)
        m_steps = chain_3d.shape[0]
        half = m_steps // 2
        if half < 4 or chain_3d.shape[1] < 2:
            return [None] * chain_3d.shape[2]
        halves = np.concatenate([chain_3d[:half], chain_3d[half : 2 * half]], axis=1)
        n_len, m_chains, d = halves.shape
        rhats = []
        for j in range(d):
            sub = halves[:, :, j]
            c_means = np.mean(sub, axis=0)
            b_var = n_len * float(np.var(c_means, ddof=1))
            w_var = float(np.mean(np.var(sub, axis=0, ddof=1)))
            if w_var <= 1.0e-15:
                rhats.append(1.0)
            else:
                var_hat = ((n_len - 1.0) / n_len) * w_var + (1.0 / n_len) * b_var
                rhats.append(round(math.sqrt(max(var_hat / w_var, 1.0)), 4))
        return rhats

    log(f"emcee/dynesty: model={model_name}, sampler={sampler_choice}, N_data={n_data}")

    emcee_res = None
    dynesty_res = None
    emcee_samples = None
    dynesty_samples = None

    if emcee_mod is not None:
        span = hi - lo
        if is_synthetic:
            centers = np.clip(truth + 0.03 * span * rng.standard_normal(ndim), lo + 0.02 * span, hi - 0.02 * span)
        else:
            cand = rng.uniform(lo, hi, size=(512, ndim))
            scores = np.array([_log_like(cand[idx]) for idx in range(len(cand))], dtype=float)
            best_idx = int(np.argmax(scores)) if np.any(np.isfinite(scores)) else 0
            centers = cand[best_idx]
        p0 = centers + 0.03 * span * rng.standard_normal((n_walkers, ndim))
        p0 = np.clip(p0, lo + 1.0e-4 * span, hi - 1.0e-4 * span)

        sampler = emcee_mod.EnsembleSampler(n_walkers, ndim, _log_prob)
        sampler.random_state = np.random.mtrand.RandomState(seed).get_state()
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            sampler.run_mcmc(p0, n_steps, progress=False)

        burn = max(1, min(n_steps - 5, int(round(burn_frac * n_steps))))
        chain_3d = sampler.get_chain(discard=burn, flat=False)
        flat_chain = sampler.get_chain(discard=burn, flat=True)
        emcee_samples = flat_chain
        acc_frac = float(np.mean(sampler.acceptance_fraction))
        rhats = _split_rhat(chain_3d)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            try:
                tau_arr = np.asarray(sampler.get_autocorr_time(discard=burn, quiet=True), dtype=float)
                tau_list = [fin(round(float(t), 2)) for t in tau_arr]
            except Exception:
                tau_list = [None] * ndim

        medians = np.percentile(flat_chain, 50.0, axis=0)
        pred_best = _eval_model(model_name, x_obs, medians)
        chi2_red = float(np.sum(((y_obs - pred_best) / y_err) ** 2)) / dof
        emcee_params = []
        for j, pname in enumerate(param_names):
            q16, q50, q84 = np.percentile(flat_chain[:, j], [16.0, 50.0, 84.0])
            tau_j = tau_list[j]
            ess_j = round(float(flat_chain.shape[0]) / max(float(tau_j), 1.0), 1) if tau_j else None
            emcee_params.append({
                "name": pname,
                "median": round(float(q50), 5),
                "err_minus": round(float(q50 - q16), 5),
                "err_plus": round(float(q84 - q50), 5),
                "rhat": rhats[j],
                "tau_int": tau_j,
                "ess": ess_j,
            })
        emcee_res = {
            "version": emcee_version,
            "n_walkers": n_walkers,
            "n_steps": n_steps,
            "burn_steps": burn,
            "n_samples": int(flat_chain.shape[0]),
            "acceptance_fraction": round(acc_frac, 4),
            "reduced_chi2": round(chi2_red, 4),
            "parameters": emcee_params,
        }

    if dynesty_mod is not None:
        def _prior_transform(u):
            return lo + np.asarray(u, dtype=float) * (hi - lo)

        dy_rng = np.random.default_rng(seed)
        dsampler = dynesty_mod.NestedSampler(
            _log_like,
            _prior_transform,
            ndim,
            nlive=n_live,
            rstate=dy_rng,
        )
        maxiter_dyn = 2000
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            dsampler.run_nested(dlogz=dlogz, maxiter=maxiter_dyn, print_progress=False)

        dres = dsampler.results
        n_iter_dyn = int(getattr(dres, "niter", len(dres.samples)))
        dyn_converged = n_iter_dyn < maxiter_dyn
        if not dyn_converged:
            log(f"dynesty stopped at maxiter={maxiter_dyn} before reaching dlogz={dlogz}")
        logz = float(dres.logz[-1])
        logzerr = float(dres.logzerr[-1])
        info_h = float(dres.information[-1]) if hasattr(dres, "information") and len(dres.information) else None
        logwt = np.asarray(dres.logwt, dtype=float)
        weights = np.exp(logwt - np.max(logwt))
        weights = weights / np.sum(weights)
        draw_n = min(1500, len(dres.samples))
        draw_idx = dy_rng.choice(len(dres.samples), size=draw_n, p=weights)
        drawn = np.asarray(dres.samples[draw_idx], dtype=float)
        dynesty_samples = drawn

        medians_d = np.percentile(drawn, 50.0, axis=0)
        pred_d = _eval_model(model_name, x_obs, medians_d)
        chi2_red_d = float(np.sum(((y_obs - pred_d) / y_err) ** 2)) / dof
        dyn_params = []
        for j, pname in enumerate(param_names):
            q16, q50, q84 = np.percentile(drawn[:, j], [16.0, 50.0, 84.0])
            dyn_params.append({
                "name": pname,
                "median": round(float(q50), 5),
                "err_minus": round(float(q50 - q16), 5),
                "err_plus": round(float(q84 - q50), 5),
            })
        dynesty_res = {
            "version": dynesty_version,
            "n_live": n_live,
            "n_iter": n_iter_dyn,
            "n_calls": int(np.sum(getattr(dres, "ncall", [0]))),
            "converged": dyn_converged,
            "stopping_reason": "dlogz" if dyn_converged else "maxiter",
            "log_evidence": round(logz, 4),
            "log_evidence_err": round(logzerr, 4),
            "kl_information_h": fin(round(info_h, 4)) if info_h is not None else None,
            "reduced_chi2": round(chi2_red_d, 4),
            "parameters": dyn_params,
        }

    # Build combined parameter summary table rows
    primary_samples = emcee_samples if emcee_samples is not None else dynesty_samples
    primary_med = np.percentile(primary_samples, 50.0, axis=0)
    x_curve = np.linspace(float(np.min(x_obs)), float(np.max(x_obs)), 100)
    y_curve = _eval_model(model_name, x_curve, primary_med)

    if _plot_data is not None:
        _plot_data["x_obs"] = x_obs.tolist()
        _plot_data["y_obs"] = y_obs.tolist()
        _plot_data["y_err"] = y_err.tolist()
        _plot_data["x_curve"] = x_curve.tolist()
        _plot_data["y_curve"] = y_curve.tolist()
        _plot_data["x_label"] = spec["x_label"]
        _plot_data["y_label"] = spec["y_label"]
        _plot_data["param_names"] = param_names
        _plot_data["emcee_p0"] = emcee_samples[:, 0].tolist() if emcee_samples is not None else None
        _plot_data["dynesty_p0"] = dynesty_samples[:, 0].tolist() if dynesty_samples is not None else None

    primary_rchi2 = emcee_res["reduced_chi2"] if emcee_res is not None else dynesty_res["reduced_chi2"]
    return {
        "emcee_version": emcee_version,
        "dynesty_version": dynesty_version,
        "sampler": sampler_choice,
        "model": model_name,
        "input_source": input_source,
        "n_data": n_data,
        "n_params": ndim,
        "reduced_chi2": primary_rchi2,
        "log_evidence": dynesty_res["log_evidence"] if dynesty_res is not None else None,
        "log_evidence_err": dynesty_res["log_evidence_err"] if dynesty_res is not None else None,
        "acceptance_fraction": emcee_res["acceptance_fraction"] if emcee_res is not None else None,
        "emcee": emcee_res,
        "dynesty": dynesty_res,
    }


def _figure(res, png_path, plot_data=None):
    """Plot observed data + posterior model fit and 1D marginalized posterior."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else {}
    fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.6, 4.2), dpi=120)

    xo = np.asarray(src.get("x_obs", []), dtype=float)
    yo = np.asarray(src.get("y_obs", []), dtype=float)
    ye = np.asarray(src.get("y_err", []), dtype=float)
    xc = np.asarray(src.get("x_curve", []), dtype=float)
    yc = np.asarray(src.get("y_curve", []), dtype=float)
    if xo.size:
        ax0.errorbar(xo, yo, yerr=ye, fmt="o", ms=4, color="#334155", label="Observations")
    if xc.size:
        ax0.plot(xc, yc, color="#dc2626", lw=1.8, label="Posterior median fit")
    ax0.set_xlabel(src.get("x_label", "x"))
    ax0.set_ylabel(src.get("y_label", "y"))
    ax0.set_title(f"{res['model']} (chi2/dof={res['reduced_chi2']:.2f})")
    ax0.legend(frameon=False, fontsize=8)

    p0_name = (src.get("param_names") or ["theta_0"])[0]
    e_p0 = src.get("emcee_p0")
    d_p0 = src.get("dynesty_p0")
    if e_p0:
        ax1.hist(e_p0, bins=24, density=True, alpha=0.55, color="#2563eb", label="emcee")
    if d_p0:
        ax1.hist(d_p0, bins=24, density=True, histtype="step", lw=1.8, color="#d97706", label="dynesty")
    ax1.set_xlabel(p0_name)
    ax1.set_ylabel("Posterior Density")
    title = "Posterior Marginal"
    if res.get("log_evidence") is not None:
        title += f" (ln Z = {res['log_evidence']:.2f})"
    ax1.set_title(title)
    ax1.legend(frameon=False, fontsize=8)
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def sample(ctx, inputs, options):
    ctx.progress(None, f"running {options['sampler']} Bayesian inference ({options['model']})")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    if res["emcee_version"] is not None:
        ctx.engine("MCMC ensemble sampling", "emcee", res["emcee_version"], module="emcee")
    if res["dynesty_version"] is not None:
        ctx.engine("nested sampling", "dynesty", res["dynesty_version"], module="dynesty")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Model", res["model"], ""],
        ["Sampler", res["sampler"], ""],
        ["Data points", res["n_data"], ""],
        ["Reduced chi2", res["reduced_chi2"], ""],
        ["emcee acceptance", res["acceptance_fraction"], ""],
        ["dynesty ln(Z)", res["log_evidence"], "nats"],
        ["dynesty sigma_lnZ", res["log_evidence_err"], "nats"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "emcee / dynesty inference summary")

    post_cols = [
        {"id": "sampler", "label": "Sampler"},
        {"id": "name", "label": "Parameter"},
        {"id": "median", "label": "Median"},
        {"id": "err_minus", "label": "-1 sigma"},
        {"id": "err_plus", "label": "+1 sigma"},
        {"id": "rhat", "label": "R-hat"},
    ]
    post_rows = []
    if res["emcee"] is not None:
        for p in res["emcee"]["parameters"]:
            post_rows.append(["emcee", p["name"], p["median"], p["err_minus"], p["err_plus"], p["rhat"]])
    if res["dynesty"] is not None:
        for p in res["dynesty"]["parameters"]:
            post_rows.append(["dynesty", p["name"], p["median"], p["err_minus"], p["err_plus"], None])
    rel = ctx.write_json("posteriors.json", _table(post_cols, post_rows))
    ctx.artifact("table", rel, "Posterior parameter estimates")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting posterior fit & marginal distribution")
        try:
            _figure(res, ctx.out_dir / "posterior.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/posterior.png", "emcee / dynesty posterior & fit")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "emcee_version": res["emcee_version"],
        "dynesty_version": res["dynesty_version"],
        "model": res["model"],
        "reduced_chi2": res["reduced_chi2"],
        "log_evidence": res["log_evidence"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with emcee/dynesty directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight emcee / dynesty lab run directly.\n\n'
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
        "    print('reduced_chi2 =', res['reduced_chi2'], 'lnZ =', res['log_evidence'])\n"
    )
