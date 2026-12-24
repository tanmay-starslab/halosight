"""halotools / halomod lab adapter: Zheng+07 HOD, halo-model P_gg(k), and projected clustering w_p(r_p).

`compute` is the whole science path and imports only stdlib, numpy, astropy, halotools, and halomod.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run halotools Zheng07 HOD + halomod TracerHaloModel (or analytic halo-model projection)."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import warnings
    import numpy as np

    survey_preset = str(opt.get("survey_preset", "custom")).strip().lower()
    valid_presets = ("custom", "sdss_mr21", "sdss_mr20", "boss_cmass", "desi_lrg", "desi_elg")
    if survey_preset not in valid_presets:
        raise ValueError(f"Unsupported survey_preset {survey_preset!r}; expected one of {valid_presets}")

    halo_solver = str(opt.get("halo_solver", "auto")).strip().lower()
    if halo_solver not in ("auto", "halomod", "halotools"):
        raise ValueError(f"Unsupported halo_solver {halo_solver!r}; expected 'auto', 'halomod', or 'halotools'")

    halo_model = str(opt.get("halo_model", "tinker10")).strip().lower()
    if halo_model not in ("tinker10", "sheth_tormen"):
        raise ValueError(f"Unsupported halo_model {halo_model!r}; expected 'tinker10' or 'sheth_tormen'")

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    preset_params = {
        "sdss_mr21": {"redshift": 0.10, "log_m_min": 12.78, "sigma_log_m": 0.68, "log_m0": 12.71, "log_m1": 13.76, "alpha": 1.15, "pi_max_mpc_h": 60.0},
        "sdss_mr20": {"redshift": 0.05, "log_m_min": 11.96, "sigma_log_m": 0.38, "log_m0": 12.01, "log_m1": 13.28, "alpha": 1.16, "pi_max_mpc_h": 60.0},
        "boss_cmass": {"redshift": 0.57, "log_m_min": 13.09, "sigma_log_m": 0.596, "log_m0": 13.077, "log_m1": 14.00, "alpha": 1.013, "pi_max_mpc_h": 80.0},
        "desi_lrg": {"redshift": 0.70, "log_m_min": 12.88, "sigma_log_m": 0.45, "log_m0": 12.90, "log_m1": 13.95, "alpha": 1.05, "pi_max_mpc_h": 80.0},
        "desi_elg": {"redshift": 1.10, "log_m_min": 11.65, "sigma_log_m": 0.35, "log_m0": 11.80, "log_m1": 13.10, "alpha": 0.90, "pi_max_mpc_h": 60.0},
    }

    eff = dict(opt)
    if survey_preset != "custom":
        eff.update(preset_params[survey_preset])

    z = float(eff.get("redshift", 0.1))
    log_m_min = float(eff.get("log_m_min", 12.78))
    sigma_log_m = float(eff.get("sigma_log_m", 0.68))
    log_m0 = float(eff.get("log_m0", 12.71))
    log_m1 = float(eff.get("log_m1", 13.76))
    alpha = float(eff.get("alpha", 1.15))
    modulate = bool(eff.get("modulate_with_cen", True))
    pi_max = float(eff.get("pi_max_mpc_h", 60.0))
    sat_conc_ratio = float(eff.get("sat_conc_ratio", 1.0))
    omega_m = float(eff.get("omega_m", 0.3111))
    omega_b = float(eff.get("omega_b", 0.0493))
    h = float(eff.get("h", 0.6766))
    sigma_8 = float(eff.get("sigma_8", 0.8102))
    n_s = float(eff.get("n_s", 0.9665))

    for name, val, lo, hi in (
        ("redshift", z, 0.0, 5.0),
        ("log_m_min", log_m_min, 10.0, 15.0),
        ("sigma_log_m", sigma_log_m, 0.02, 2.0),
        ("log_m0", log_m0, 9.0, 15.5),
        ("log_m1", log_m1, 10.5, 16.0),
        ("alpha", alpha, 0.1, 2.5),
        ("pi_max_mpc_h", pi_max, 5.0, 200.0),
        ("sat_conc_ratio", sat_conc_ratio, 0.2, 4.0),
        ("omega_m", omega_m, 0.1, 0.6),
        ("h", h, 0.5, 0.9),
        ("sigma_8", sigma_8, 0.5, 1.2),
        ("n_s", n_s, 0.8, 1.1),
    ):
        if not math.isfinite(val) or val < lo or val > hi:
            raise ValueError(f"halotools parameter {name!r} ({val}) must be finite and within [{lo}, {hi}]")
    if not math.isfinite(omega_b) or omega_b < 0.01 or omega_b > 0.12 or omega_b >= 0.5 * omega_m:
        raise ValueError(f"omega_b ({omega_b}) must be within [0.01, 0.12] and < 0.5 * omega_m ({0.5 * omega_m:.4f})")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            import halotools
            from halotools.empirical_models import PrebuiltHodModelFactory
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'halotools'. Install the 'dyn' managed environment "
            "(or run: pip install halotools halomod)."
        ) from exc

    try:
        halotools_version = meta.version("halotools")
    except Exception:
        halotools_version = str(getattr(halotools, "__version__", "installed"))

    fallback_notice = None
    halomod_mod = None
    halomod_version = None
    TracerHaloModel = None
    if halo_solver in ("auto", "halomod"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
                warnings.simplefilter("ignore")
                import halomod as halomod_mod
                from halomod import TracerHaloModel
            try:
                halomod_version = meta.version("halomod")
            except Exception:
                halomod_version = str(getattr(halomod_mod, "__version__", "installed"))
        except ImportError as exc:
            if halo_solver == "halomod":
                raise ImportError(
                    "Missing upstream package 'halomod'. Install the 'dyn' managed environment "
                    "(or run: pip install halomod)."
                ) from exc
            fallback_notice = "halomod unavailable; fell back to analytic halo-model approximation"
            log(fallback_notice)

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

    def _parse_obs_clustering(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []
        kind = None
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
            if not rows and header is None:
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
                    raise ValueError(f"Clustering table row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                rk = next((k for k in ("rp_mpc_h", "rp", "r_p") if k in rmap), None)
                wk = next((k for k in ("wp_mpc_h", "wp", "w_p") if k in rmap), None)
                kk = next((k for k in ("k_h_mpc", "k") if k in rmap), None)
                pk = next((k for k in ("p_gg", "pk", "p_k") if k in rmap), None)
                ek = next((k for k in ("err", "sigma", "error", "wp_err", "p_err") if k in rmap), None)
                if rk is not None and wk is not None:
                    kind = kind or "wp"
                    xv_s, yv_s = rmap[rk], rmap[wk]
                elif kk is not None and pk is not None:
                    kind = kind or "pk"
                    xv_s, yv_s = rmap[kk], rmap[pk]
                else:
                    raise ValueError("Clustering table header must contain (rp_mpc_h, wp_mpc_h) or (k_h_mpc, p_gg)")
                try:
                    xv = float(xv_s)
                    yv = float(yv_s)
                    ev = float(rmap[ek]) if ek is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            else:
                kind = kind or "wp"
                try:
                    xv = float(parts[0])
                    yv = float(parts[1])
                    ev = float(parts[2]) if len(parts) >= 3 else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            if not (math.isfinite(xv) and xv > 0.0 and math.isfinite(yv)):
                raise ValueError(f"Row {line_no} contains invalid coordinate or observable")
            if ev is not None and (not math.isfinite(ev) or ev <= 0.0):
                raise ValueError(f"Row {line_no} contains non-positive error {ev}")
            rows.append({"x": xv, "y": yv, "err": ev})
        if not rows:
            raise ValueError("Observed clustering table contains zero valid rows")
        return kind or "wp", rows

    def _decode_utf8(raw_bytes, label):
        try:
            return raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{label} must be UTF-8 encoded text: {exc}") from exc

    obs_raw = inputs_map.get("observations")
    obs_kind, obs_rows = None, None
    if obs_raw is not None and str(obs_raw).strip():
        _, obs_bytes = _read_confined_bytes(obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Observed clustering table")
        obs_kind, obs_rows = _parse_obs_clustering(_decode_utf8(obs_bytes, "Observed clustering table"))

    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")

    def _project_wp(rp_grid, r_src, xi_1h, xi_2h, xi_tot):
        r_arr = np.asarray(r_src, dtype=float)
        ok = r_arr > 0.0
        r_arr = r_arr[ok]
        order = np.argsort(r_arr)
        r_arr = r_arr[order]
        x1 = np.asarray(xi_1h, dtype=float)[ok][order]
        x2 = np.asarray(xi_2h, dtype=float)[ok][order]
        xt = np.asarray(xi_tot, dtype=float)[ok][order]
        pi_grid = np.concatenate(([0.0], np.geomspace(1.0e-3, pi_max, 256)))
        out = []
        for rp in rp_grid:
            rr = np.sqrt(rp * rp + pi_grid * pi_grid)
            w1 = 2.0 * float(trapz(np.interp(rr, r_arr, x1, left=x1[0], right=0.0), pi_grid))
            w2 = 2.0 * float(trapz(np.interp(rr, r_arr, x2, left=x2[0], right=0.0), pi_grid))
            wt = 2.0 * float(trapz(np.interp(rr, r_arr, xt, left=xt[0], right=0.0), pi_grid))
            out.append({"rp_mpc_h": round(float(rp), 5), "wp_1h": round(w1, 4), "wp_2h": round(w2, 4), "wp_tot": round(wt, 4)})
        return out

    def _eh98_pk_and_sigma(k_grid, m_grid):
        theta_cmb = 2.7255 / 2.7
        omh2 = omega_m * h * h
        obh2 = omega_b * h * h
        f_b = omega_b / max(omega_m, 1.0e-6)
        k_eq = 7.46e-2 * omh2 / (theta_cmb ** 2)
        z_eq = 2.50e4 * omh2 / (theta_cmb ** 4)
        b1 = 0.313 * (omh2 ** (-0.419)) * (1.0 + 0.607 * (omh2 ** 0.674))
        b2 = 0.238 * (omh2 ** 0.223)
        z_d = 1291.0 * (omh2 ** 0.251) / (1.0 + 0.659 * (omh2 ** 0.828)) * (1.0 + b1 * (obh2 ** b2))
        _ = z_eq / max(1.0 + z_d, 1.0)
        s_sound = 44.5 * math.log(9.83 / max(omh2, 1e-4)) / math.sqrt(1.0 + 10.0 * (obh2 ** 0.75)) * h
        alpha_c = (46.9 * omh2) ** 0.670 * (1.0 + (32.1 * omh2) ** (-0.532))
        alpha_c = alpha_c ** (-f_b) * ((12.0 * omh2) ** 0.424 * (1.0 + (45.0 * omh2) ** (-0.582))) ** (-(f_b ** 3))
        beta_c = 1.0 / max(1.0 - 0.949 * f_b, 0.05)

        def _t0_tilde(k_v, ac, bc):
            q = k_v / (13.41 * k_eq / max(h, 0.2))
            c = 14.2 / max(ac, 0.1) + 386.0 / (1.0 + 69.9 * (q ** 1.08))
            ln_e = np.log(math.e + 1.8 * bc * q)
            return ln_e / (ln_e + c * (q ** 2))

        k_arr = np.asarray(k_grid, dtype=float)
        f_w = 1.0 / (1.0 + (k_arr * s_sound / 5.4) ** 4)
        t_c = f_w * _t0_tilde(k_arr, 1.0, beta_c) + (1.0 - f_w) * _t0_tilde(k_arr, alpha_c, beta_c)
        t_k = (1.0 - f_b) * t_c + f_b * _t0_tilde(k_arr, 1.0, 1.0) / (1.0 + (k_arr * s_sound / 5.2) ** 2)

        # Carroll+92 linear growth D(z) normalized to D(0) = 1
        def _growth_unnorm(zv):
            om_z = omega_m * ((1.0 + zv) ** 3) / (omega_m * ((1.0 + zv) ** 3) + (1.0 - omega_m))
            ol_z = 1.0 - om_z
            return (2.5 * om_z / (1.0 + zv)) / (om_z ** (4.0 / 7.0) - ol_z + (1.0 + 0.5 * om_z) * (1.0 + ol_z / 70.0))

        d_z = _growth_unnorm(z) / max(_growth_unnorm(0.0), 1.0e-9)
        pk_unnorm = (k_arr ** n_s) * (t_k ** 2)

        # Normalize to sigma_8 at R = 8 Mpc/h
        k_sig = np.geomspace(1.0e-4, 40.0, 512)
        f_ws = 1.0 / (1.0 + (k_sig * s_sound / 5.4) ** 4)
        t_cs = f_ws * _t0_tilde(k_sig, 1.0, beta_c) + (1.0 - f_ws) * _t0_tilde(k_sig, alpha_c, beta_c)
        t_ks = (1.0 - f_b) * t_cs + f_b * _t0_tilde(k_sig, 1.0, 1.0) / (1.0 + (k_sig * s_sound / 5.2) ** 2)
        pk_s = (k_sig ** n_s) * (t_ks ** 2)
        kr8 = k_sig * 8.0
        w8 = 3.0 * (np.sin(kr8) - kr8 * np.cos(kr8)) / np.maximum(kr8 ** 3, 1.0e-12)
        sig8_sq = float(trapz((k_sig ** 2) * pk_s * (w8 ** 2) / (2.0 * math.pi ** 2), k_sig))
        norm = (sigma_8 ** 2) / max(sig8_sq, 1.0e-30)
        p_lin = norm * (d_z ** 2) * pk_unnorm

        rho_m = 2.77536627e11 * omega_m
        r_m = (3.0 * np.asarray(m_grid, dtype=float) / (4.0 * math.pi * rho_m)) ** (1.0 / 3.0)
        sig_m = np.empty_like(r_m)
        for im, rv in enumerate(r_m):
            kr = k_sig * rv
            wm = 3.0 * (np.sin(kr) - kr * np.cos(kr)) / np.maximum(kr ** 3, 1.0e-12)
            s2 = float(trapz((k_sig ** 2) * norm * pk_s * (wm ** 2) / (2.0 * math.pi ** 2), k_sig))
            sig_m[im] = d_z * math.sqrt(max(s2, 1.0e-30))
        r200 = (3.0 * np.asarray(m_grid, dtype=float) / (4.0 * math.pi * 200.0 * rho_m)) ** (1.0 / 3.0)
        return p_lin, sig_m, r200, d_z

    log(f"halotools {halotools_version}: z={z:.2f}, logMmin={log_m_min:.2f}, alpha={alpha:.2f}, halo_model={halo_model}")

    k_out = np.geomspace(1.0e-3, 30.0, 80)
    rp_out = np.geomspace(0.1, 40.0, 28)
    log_m_out = np.linspace(10.0, 15.6, 57)
    masses_out = 10.0 ** log_m_out

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
        warnings.simplefilter("ignore")
        hod = PrebuiltHodModelFactory("zheng07", redshift=z, modulate_with_cenocc=modulate)
        hod.param_dict["logMmin"] = log_m_min
        hod.param_dict["sigma_logM"] = sigma_log_m
        hod.param_dict["logM0"] = log_m0
        hod.param_dict["logM1"] = log_m1
        hod.param_dict["alpha"] = alpha
        nc_ht = np.asarray(hod.mean_occupation_centrals(prim_haloprop=masses_out), dtype=float)
        ns_ht = np.asarray(hod.mean_occupation_satellites(prim_haloprop=masses_out), dtype=float)
        nt_ht = nc_ht + ns_ht

    backend_used = "halotools"
    if TracerHaloModel is not None:
        backend_used = "halomod"
        hmf_name = "SMT" if halo_model == "sheth_tormen" else "Tinker10"
        bias_name = "SMT01" if halo_model == "sheth_tormen" else "Tinker10"
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            from astropy import units as u
            from astropy.cosmology import FlatLambdaCDM

            cosmo = FlatLambdaCDM(
                H0=100.0 * h,
                Om0=omega_m,
                Ob0=omega_b,
                Tcmb0=2.7255,
                Neff=3.046,
                m_nu=[0.0, 0.0, 0.06] * u.eV,
            )
            thm_kwargs = {
                "z": z,
                "sigma_8": sigma_8,
                "n": n_s,
                "cosmo_model": cosmo,
                "hmf_model": hmf_name,
                "bias_model": bias_name,
                "hod_model": "Zheng05",
                # halomod's own k range starts at 0.01; interpolating below it repeated the k = 0.01 value.
                "hm_logk_min": -3.0,
                "hm_logk_max": 1.5,
                "hod_params": {
                    "M_min": log_m_min,
                    "sig_logm": sigma_log_m,
                    "M_0": log_m0,
                    "M_1": log_m1,
                    "alpha": alpha,
                    "central": modulate,
                },
            }
            if abs(sat_conc_ratio - 1.0) > 1.0e-4:
                thm_kwargs["tracer_profile_model"] = "NFW"
                thm_kwargs["tracer_concentration_model"] = "Duffy08"
                thm_kwargs["tracer_concentration_params"] = {"norm": sat_conc_ratio}
            thm = TracerHaloModel(**thm_kwargs)

            lm_src = np.log10(np.maximum(np.asarray(thm.m, dtype=float), 1.0))
            order_m = np.argsort(lm_src)
            lm_src = lm_src[order_m]
            dn_out = np.interp(log_m_out, lm_src, np.asarray(thm.dndlnm, dtype=float)[order_m])
            bh_out = np.interp(log_m_out, lm_src, np.asarray(thm.halo_bias, dtype=float)[order_m])

            kh = np.asarray(thm.k_hm, dtype=float)
            ok = np.argsort(kh)
            ln_kh = np.log(np.maximum(kh[ok], 1.0e-8))
            ln_ko = np.log(k_out)
            p1h_out = np.exp(np.interp(ln_ko, ln_kh, np.log(np.maximum(np.asarray(thm.power_1h_auto_tracer, dtype=float)[ok], 1.0e-30))))
            p2h_out = np.exp(np.interp(ln_ko, ln_kh, np.log(np.maximum(np.asarray(thm.power_2h_auto_tracer, dtype=float)[ok], 1.0e-30))))
            pgg_out = np.exp(np.interp(ln_ko, ln_kh, np.log(np.maximum(np.asarray(thm.power_auto_tracer, dtype=float)[ok], 1.0e-30))))

            kl = np.asarray(thm.k, dtype=float)
            pl = np.asarray(thm.power, dtype=float)
            ok_l = (kl > 0.0) & (pl > 0.0)
            plin_out = np.exp(np.interp(ln_ko, np.log(kl[ok_l]), np.log(pl[ok_l])))

            projected_corr = _project_wp(
                rp_out, thm.r, thm.corr_1h_auto_tracer, thm.corr_2h_auto_tracer, thm.corr_auto_tracer
            )
            r_arr = np.asarray(thm.r, dtype=float)
            xt_arr = np.asarray(thm.corr_auto_tracer, dtype=float)
            n_gal = float(thm.mean_tracer_den)
            f_sat = float(thm.satellite_fraction)
            b_gal = float(thm.bias_effective_tracer)
            growth_d_z = float(getattr(thm, "growth_factor", 1.0))
    else:
        p_lin, sig_m, r200, growth_d_z = _eh98_pk_and_sigma(k_out, masses_out)
        plin_out = p_lin
        nu_m = 1.686 / np.maximum(sig_m, 1.0e-6)
        rho_m = 2.77536627e11 * omega_m
        dlnsig_dlnm = np.abs(np.gradient(np.log(np.maximum(sig_m, 1.0e-12)), np.log(masses_out)))
        if halo_model == "sheth_tormen":
            a_st, p_st, big_a = 0.707, 0.3, 0.3222
            f_nu = big_a * math.sqrt(2.0 * a_st / math.pi) * (1.0 + (a_st * nu_m ** 2) ** (-p_st)) * (nu_m) * np.exp(-0.5 * a_st * nu_m ** 2)
            bh_out = 1.0 + (a_st * nu_m ** 2 - 1.0) / 1.686 + (2.0 * p_st / 1.686) / (1.0 + (a_st * nu_m ** 2) ** p_st)
        else:
            # Tinker+10 Eq. (8) at Delta=200: alpha=0.368, beta=0.589, gamma=0.864, -2*phi=+1.458, 2*eta=-0.486
            # Include the nu factor so f_nu represents nu * f(nu) in dn/dlnM = (rho_m/M) * nu * f(nu) * |dln(sigma)/dlnM|
            f_nu = (
                nu_m
                * 0.368
                * (1.0 + (0.589 * nu_m) ** 1.458)
                * (nu_m ** (-0.486))
                * np.exp(-0.5 * 0.864 * nu_m ** 2)
            )
            y_d = math.log10(200.0)
            big_a_b = 1.0 + 0.24 * y_d * math.exp(-((4.0 / y_d) ** 4))
            a_b = 0.44 * y_d - 0.88
            big_c_b = 0.019 + 0.107 * y_d + 0.19 * math.exp(-((4.0 / y_d) ** 4))
            bh_out = 1.0 + (
                -big_a_b * (nu_m ** a_b) / (nu_m ** a_b + 1.686 ** a_b)
                + 0.183 * (nu_m ** 1.5)
                + big_c_b * (nu_m ** 2.4)
            )
        dn_out = (rho_m / masses_out) * f_nu * dlnsig_dlnm
        c_out = sat_conc_ratio * (9.0 / (1.0 + z)) * ((masses_out / 1.0e12) ** (-0.11))

        ln_m = np.log(masses_out)
        n_cen_tot = float(trapz(dn_out * nc_ht, ln_m))
        n_sat_tot = float(trapz(dn_out * ns_ht, ln_m))
        n_gal = max(n_cen_tot + n_sat_tot, 1.0e-18)
        f_sat = max(0.0, min(1.0, n_sat_tot / n_gal))
        b_gal = max(0.3, min(30.0, float(trapz(dn_out * bh_out * nt_ht, ln_m)) / n_gal))

        # Truncated NFW u(k|M)
        rs = r200 / np.maximum(c_out, 1.0)
        x_kr = k_out[:, None] * rs[None, :]
        # Smooth NFW Fourier profile approximation u(k|M) ~ 1 / (1 + (k r_s)^1.4)
        u_km = 1.0 / (1.0 + (0.65 * x_kr) ** 1.5)
        w_m = np.full(len(log_m_out), (15.6 - 10.0) * math.log(10.0) / (len(log_m_out) - 1))
        w_m[0] *= 0.5
        w_m[-1] *= 0.5
        w_dn = w_m * dn_out
        if modulate:
            sat_cond = np.where(nc_ht > 1.0e-12, ns_ht / np.maximum(nc_ht, 1.0e-12), 0.0)
            n_cs = ns_ht
            n_ss = nc_ht * (sat_cond ** 2)
        else:
            n_cs = nc_ht * ns_ht
            n_ss = ns_ht ** 2
        inv_ng2 = 1.0 / (n_gal * n_gal)
        p1h_out = np.maximum(2.0 * inv_ng2 * (u_km @ (w_dn * n_cs)) + inv_ng2 * ((u_km ** 2) @ (w_dn * n_ss)), 1.0e-30)
        i_2h = float(np.sum(w_dn * bh_out * nc_ht)) + (u_km @ (w_dn * bh_out * ns_ht))
        p2h_out = np.maximum(p_lin * ((i_2h / n_gal) ** 2), 1.0e-30)
        pgg_out = p1h_out + p2h_out

        r_arr = np.geomspace(0.05, 180.0, 80)
        damp = k_out * np.exp(-(k_out ** 2) / (25.0 ** 2)) / (2.0 * math.pi ** 2)
        xi_1h = np.empty_like(r_arr)
        xi_2h = np.empty_like(r_arr)
        for ir, rv in enumerate(r_arr):
            kr = k_out * rv
            j0 = np.where(kr < 1.0e-4, 1.0 - (kr ** 2) / 6.0, np.sin(kr) / np.maximum(kr, 1.0e-12))
            xi_1h[ir] = float(trapz(k_out * damp * p1h_out * j0, k_out))
            xi_2h[ir] = float(trapz(k_out * damp * p2h_out * j0, k_out))
        xt_arr = xi_1h + xi_2h
        projected_corr = _project_wp(rp_out, r_arr, xi_1h, xi_2h, xt_arr)

    ln_m_grid = np.log(masses_out)
    denom_m = max(float(trapz(dn_out * nt_ht, ln_m_grid)), 1.0e-30)
    mean_log_m = float(trapz(dn_out * nt_ht * log_m_out, ln_m_grid)) / denom_m

    r0_mpc_h = 5.0
    for ir in range(len(r_arr) - 1):
        if xt_arr[ir] >= 1.0 >= xt_arr[ir + 1] and abs(xt_arr[ir] - xt_arr[ir + 1]) > 1.0e-12:
            frac = max(0.0, min(1.0, (xt_arr[ir] - 1.0) / (xt_arr[ir] - xt_arr[ir + 1])))
            r0_mpc_h = math.exp(math.log(max(float(r_arr[ir]), 1.0e-6)) * (1.0 - frac) + math.log(max(float(r_arr[ir + 1]), 1.0e-6)) * frac)
            break

    k_cross = 0.5
    for ik in range(len(k_out) - 1):
        d0 = float(p1h_out[ik] - p2h_out[ik])
        d1 = float(p1h_out[ik + 1] - p2h_out[ik + 1])
        if d0 <= 0.0 <= d1 and abs(d1 - d0) > 1.0e-30:
            frac = max(0.0, min(1.0, -d0 / (d1 - d0)))
            k_cross = math.exp(math.log(float(k_out[ik])) * (1.0 - frac) + math.log(float(k_out[ik + 1])) * frac)
            break

    hod_curve = [
        {
            "log_m_msun_h": round(float(log_m_out[i]), 3),
            "n_cen": round(float(nc_ht[i]), 5),
            "n_sat": round(float(ns_ht[i]), 5),
            "n_tot": round(float(nt_ht[i]), 5),
            "dndlnm": fin(float(dn_out[i])),
            "halo_bias": round(float(bh_out[i]), 4),
        }
        for i in range(0, len(log_m_out), 2)
    ]

    power_spectrum = [
        {
            "k_h_mpc": round(float(k_out[i]), 6),
            "p_lin": fin(float(plin_out[i])),
            "p_1h": fin(float(p1h_out[i])),
            "p_2h": fin(float(p2h_out[i])),
            "p_gg": fin(float(pgg_out[i])),
        }
        for i in range(len(k_out))
    ]

    obs_comparison = None
    if obs_rows:
        diffs = []
        chi2_terms = []
        if obs_kind == "wp":
            xp = np.array([c["rp_mpc_h"] for c in projected_corr], dtype=float)
            yp = np.array([c["wp_tot"] for c in projected_corr], dtype=float)
        else:
            xp = k_out
            yp = pgg_out
        x_lo, x_hi = float(xp[0]), float(xp[-1])
        in_range_rows = [r for r in obs_rows if x_lo <= r["x"] <= x_hi]
        if not in_range_rows:
            raise ValueError(
                f"Observed {obs_kind} x coordinates fall outside model grid [{x_lo:.4g}, {x_hi:.4g}]"
            )
        for r in in_range_rows:
            pred = float(np.exp(np.interp(math.log(r["x"]), np.log(xp), np.log(np.maximum(yp, 1.0e-30)))))
            d = r["y"] - pred
            diffs.append(d)
            if r["err"] is not None:
                chi2_terms.append((d / r["err"]) ** 2)
        dof_obs = len(chi2_terms)
        obs_comparison = {
            "observable": obs_kind,
            "n_points": len(in_range_rows),
            "n_points_skipped": len(obs_rows) - len(in_range_rows),
            "rms_residual": round(math.sqrt(sum(d * d for d in diffs) / len(diffs)), 4),
            "dof": dof_obs if chi2_terms else None,
            "reduced_chi2": round(sum(chi2_terms) / dof_obs, 4) if chi2_terms else None,
        }

    if _plot_data is not None:
        _plot_data["hod_curve"] = hod_curve
        _plot_data["power_spectrum"] = power_spectrum
        _plot_data["projected_corr"] = projected_corr
        _plot_data["obs_kind"] = obs_kind
        _plot_data["obs_rows"] = obs_rows

    return {
        "halotools_version": halotools_version,
        "halomod_version": halomod_version,
        "backend_used": backend_used,
        "fallback_notice": fallback_notice,
        "survey_preset": survey_preset,
        "halo_model": halo_model,
        "redshift": z,
        "n_gal_h3_mpc3": fin(n_gal),
        "f_sat": round(f_sat, 4),
        "b_gal": round(b_gal, 4),
        "mean_log_m_halo": round(mean_log_m, 4),
        "growth_factor_d_z": round(growth_d_z, 4),
        "r0_mpc_h": round(r0_mpc_h, 4),
        "k_cross_h_mpc": round(k_cross, 4),
        "hod_curve": hod_curve,
        "power_spectrum": power_spectrum,
        "projected_corr": projected_corr,
        "observed_comparison": obs_comparison,
    }


def _figure(res, png_path, plot_data=None):
    """Plot Zheng+07 HOD occupation, 1h+2h P_gg(k), and projected w_p(r_p)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else res
    hod = src.get("hod_curve") or []
    pk = src.get("power_spectrum") or []
    wp = src.get("projected_corr") or []
    obs_kind = src.get("obs_kind")
    obs_rows = src.get("obs_rows") or []

    fig, (ax0, ax1, ax2) = plt.subplots(1, 3, figsize=(12.2, 3.8), dpi=120)
    if hod:
        lm = [r["log_m_msun_h"] for r in hod]
        ax0.semilogy(lm, [max(r["n_cen"], 1.0e-5) for r in hod], color="#1d4ed8", lw=1.6, label=r"$\langle N_{\rm cen}\rangle$")
        ax0.semilogy(lm, [max(r["n_sat"], 1.0e-5) for r in hod], color="#dc2626", lw=1.6, ls="--", label=r"$\langle N_{\rm sat}\rangle$")
        ax0.set_ylim(1.0e-3, 100.0)
        ax0.set_xlabel(r"$\log_{10}(M_h / M_\odot\,h^{-1})$")
        ax0.set_ylabel("Mean Occupation")
        ax0.set_title(f"Zheng+07 HOD (f_sat={res['f_sat']:.2f})")
        ax0.legend(frameon=False, fontsize=8)

    if pk:
        kv = [r["k_h_mpc"] for r in pk]
        ax1.loglog(kv, [r["p_gg"] for r in pk], color="#0f172a", lw=1.8, label=r"$P_{gg}(k)$")
        ax1.loglog(kv, [r["p_1h"] for r in pk], color="#dc2626", lw=1.2, ls="--", label="1-halo")
        ax1.loglog(kv, [r["p_2h"] for r in pk], color="#2563eb", lw=1.2, ls=":", label="2-halo")
        if obs_kind == "pk" and obs_rows:
            ax1.errorbar([r["x"] for r in obs_rows], [r["y"] for r in obs_rows], yerr=[r["err"] or 0.0 for r in obs_rows], fmt="o", ms=4, color="#d97706", label="Observed")
        ax1.set_xlabel(r"$k$ ($h\,\mathrm{Mpc}^{-1}$)")
        ax1.set_ylabel(r"$P_{gg}(k)$ ($h^{-3}\,\mathrm{Mpc}^3$)")
        ax1.set_title(f"Galaxy Power Spectrum (b={res['b_gal']:.2f})")
        ax1.legend(frameon=False, fontsize=8)

    if wp:
        rp = [r["rp_mpc_h"] for r in wp]
        ax2.loglog(rp, [max(r["wp_tot"], 1.0e-4) for r in wp], color="#0f766e", lw=1.8, label=r"$w_p(r_p)$")
        if obs_kind == "wp" and obs_rows:
            ax2.errorbar([r["x"] for r in obs_rows], [r["y"] for r in obs_rows], yerr=[r["err"] or 0.0 for r in obs_rows], fmt="o", ms=4, color="#d97706", label="Observed")
        ax2.set_xlabel(r"$r_p$ ($h^{-1}\,\mathrm{Mpc}$)")
        ax2.set_ylabel(r"$w_p(r_p)$ ($h^{-1}\,\mathrm{Mpc}$)")
        ax2.set_title(f"Projected Correlation (r0={res['r0_mpc_h']:.2f})")
        ax2.legend(frameon=False, fontsize=8)

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def model(ctx, inputs, options):
    sp = str(options.get("survey_preset", "custom")).strip().lower()
    z_label = f"preset={sp}" if sp != "custom" else f"z={options['redshift']:.2f}"
    ctx.progress(None, f"running halotools HOD & halo-model clustering ({z_label})")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("HOD occupation modeling", "halotools", res["halotools_version"], module="halotools")
    if res["halomod_version"] is not None and res["backend_used"] == "halomod":
        ctx.engine("halo-model clustering", "halomod", res["halomod_version"], module="halomod")
    ctx.progress(0.75, f"writing results (z={res['redshift']:.2f})")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Backend used", res["backend_used"], ""],
        ["Redshift z", res["redshift"], ""],
        ["Galaxy number density n_gal", res["n_gal_h3_mpc3"], "h^3 Mpc^-3"],
        ["Satellite fraction f_sat", res["f_sat"], ""],
        ["Effective galaxy bias b_gal", res["b_gal"], ""],
        ["Mean host halo log10(M)", res["mean_log_m_halo"], "Msun/h"],
        ["Correlation length r0", res["r0_mpc_h"], "Mpc/h"],
        ["1h-2h crossover k_cross", res["k_cross_h_mpc"], "h/Mpc"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "halotools / halomod HOD summary")

    hod_cols = [
        {"id": "log_m_msun_h", "label": "log10(M_h)", "unit": "Msun/h"},
        {"id": "n_cen", "label": "<N_cen>"},
        {"id": "n_sat", "label": "<N_sat>"},
        {"id": "n_tot", "label": "<N_tot>"},
        {"id": "halo_bias", "label": "b_h(M)"},
    ]
    rel = ctx.write_json("hod.json", _table(hod_cols, [[r[c["id"]] for c in hod_cols] for r in res["hod_curve"]]))
    ctx.artifact("table", rel, "Zheng+07 HOD occupation curve")

    wp_cols = [
        {"id": "rp_mpc_h", "label": "r_p", "unit": "Mpc/h"},
        {"id": "wp_1h", "label": "w_p,1h", "unit": "Mpc/h"},
        {"id": "wp_2h", "label": "w_p,2h", "unit": "Mpc/h"},
        {"id": "wp_tot", "label": "w_p,tot", "unit": "Mpc/h"},
    ]
    rel = ctx.write_json("clustering.json", _table(wp_cols, [[r[c["id"]] for c in wp_cols] for r in res["projected_corr"]]))
    ctx.artifact("table", rel, "Projected galaxy correlation w_p(r_p)")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting HOD, P_gg(k), and w_p(r_p)")
        try:
            _figure(res, ctx.out_dir / "clustering.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/clustering.png", "halotools HOD & clustering")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "halotools_version": res["halotools_version"],
        "halomod_version": res["halomod_version"],
        "n_gal_h3_mpc3": res["n_gal_h3_mpc3"],
        "f_sat": res["f_sat"],
        "b_gal": res["b_gal"],
        "r0_mpc_h": res["r0_mpc_h"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with halotools/halomod directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight halotools / halomod lab run directly.\n\n'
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
        "    print('b_gal =', res['b_gal'], 'f_sat =', res['f_sat'])\n"
    )
