"""pyigm lab adapter: IGM/CGM H I CDDF, cosmic incidence l(z), and covering fraction.

`_install_imp_shim` and `compute` are self-contained (stdlib, numpy, pyigm) so the
exported run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def _install_imp_shim():
    """Provide Python <3.12 `imp.find_module` from importlib.util for pyigm on Python 3.12."""
    import importlib.util
    import sys
    import types

    if "imp" in sys.modules or importlib.util.find_spec("imp") is not None:
        return

    def find_module(name, path=None):
        spec = importlib.util.find_spec(name)
        if spec is None:
            raise ImportError(f"No module named {name!r}", name=name)
        locs = spec.submodule_search_locations
        loc = list(locs)[0] if locs else (spec.origin or "")
        return None, loc, ("", "", 5)

    shim = types.ModuleType("imp")
    shim.find_module = find_module
    sys.modules["imp"] = shim


def compute(inputs, opt, log=print, _plot_data=None):
    """Evaluate H I CDDF f(N_HI, X), cosmic incidence l(z), mean free path, and CGM profile via pyigm."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    cddf_model = str(opt.get("cddf_model", "prochaska2014")).strip().lower()
    if cddf_model not in ("prochaska2014", "inoue2014", "double_power_law"):
        raise ValueError(
            f"Unsupported cddf_model {cddf_model!r}; expected prochaska2014, inoue2014, or double_power_law"
        )

    galaxy_pop = str(opt.get("galaxy_population", "star_forming")).strip().lower()
    if galaxy_pop not in ("star_forming", "quiescent", "all"):
        raise ValueError(
            f"Unsupported galaxy_population {galaxy_pop!r}; expected star_forming, quiescent, or all"
        )

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    z = float(opt.get("redshift", 2.4))
    log_min = float(opt.get("log_nhi_min", 12.0))
    log_max = float(opt.get("log_nhi_max", 22.0))
    n_cddf_bins = int(opt.get("n_cddf_bins", 60))
    gamma_z = float(opt.get("gamma_z", 1.5))
    dpl_log_n_star = float(opt.get("dpl_log_n_star", 20.5))
    dpl_beta_1 = float(opt.get("dpl_beta_1", 1.25))
    dpl_beta_2 = float(opt.get("dpl_beta_2", 2.65))
    z_min = float(opt.get("z_min", 0.0))
    z_max = float(opt.get("z_max", 5.5))
    n_z_bins = int(opt.get("n_z_bins", 24))
    r_vir_kpc = float(opt.get("r_vir_kpc", 160.0))
    log_mstar = float(opt.get("log_mstar", 10.4))
    log_nhi_threshold = float(opt.get("log_nhi_threshold", 14.5))

    for pname, val in (
        ("redshift", z),
        ("log_nhi_min", log_min),
        ("log_nhi_max", log_max),
        ("gamma_z", gamma_z),
        ("dpl_log_n_star", dpl_log_n_star),
        ("dpl_beta_1", dpl_beta_1),
        ("dpl_beta_2", dpl_beta_2),
        ("z_min", z_min),
        ("z_max", z_max),
        ("r_vir_kpc", r_vir_kpc),
        ("log_mstar", log_mstar),
        ("log_nhi_threshold", log_nhi_threshold),
    ):
        if not math.isfinite(val):
            raise ValueError(f"pyigm parameter {pname!r} must be finite")

    if not (0.0 <= z <= 12.0):
        raise ValueError("redshift must be in [0.0, 12.0]")
    if not (10.0 <= log_min <= 22.0) or not (12.0 <= log_max <= 24.0):
        raise ValueError("log_nhi_min / log_nhi_max out of bounds")
    if log_max - log_min < 0.5:
        raise ValueError("log_nhi_max must exceed log_nhi_min by at least 0.5 dex")
    if not (16 <= n_cddf_bins <= 200):
        raise ValueError("n_cddf_bins must be in [16, 200]")
    if not (-2.0 <= gamma_z <= 6.0):
        raise ValueError("gamma_z must be in [-2.0, 6.0]")
    if not (17.0 <= dpl_log_n_star <= 22.5):
        raise ValueError("dpl_log_n_star must be in [17.0, 22.5]")
    if not (0.2 <= dpl_beta_1 <= 4.0) or not (0.5 <= dpl_beta_2 <= 6.0):
        raise ValueError("dpl_beta_1 / dpl_beta_2 out of bounds")
    if dpl_beta_2 <= dpl_beta_1:
        raise ValueError("dpl_beta_2 must be strictly greater than dpl_beta_1")
    if not (0.0 <= z_min <= 10.0) or not (0.1 <= z_max <= 12.0) or z_max <= z_min:
        raise ValueError("z_min / z_max bounds invalid")
    if not (8 <= n_z_bins <= 120):
        raise ValueError("n_z_bins must be in [8, 120]")
    if not (10.0 <= r_vir_kpc <= 1500.0):
        raise ValueError("r_vir_kpc must be in [10.0, 1500.0]")
    if not (6.0 <= log_mstar <= 13.0):
        raise ValueError("log_mstar must be in [6.0, 13.0]")
    if not (11.0 <= log_nhi_threshold <= 22.0):
        raise ValueError("log_nhi_threshold must be in [11.0, 22.0]")

    _install_imp_shim()
    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import pyigm
            from pyigm.fN.fnmodel import FNModel
    except ImportError as exc:
        raise ImportError(
            "needs pyigm, not installed. Install the 'cgm' managed environment "
            "(or run: pip install git+https://github.com/pyigm/pyigm.git@fef47716146bdafbf073c43603a5e24511ff3e38)."
        ) from exc

    try:
        from astropy import cosmology as ap_cosmo
        planck18_cosmo = ap_cosmo.FlatLambdaCDM(H0=67.4, Om0=0.315)
    except Exception:
        planck18_cosmo = None
    try:
        from pyigm.utils import cosm_xz as pyigm_cosm_xz
    except Exception:
        pyigm_cosm_xz = None

    try:
        pyigm_version = meta.version("pyigm")
    except Exception:
        pyigm_version = str(getattr(pyigm, "__version__", "0.1.dev0"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"absorber_catalog": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    def _read_confined_bytes(raw_path, allowed_exts, max_bytes, label):
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise ValueError(f"{label} path must be a non-empty valid file path")
        p = Path(raw_str)
        if p.name in ("", ".", ".."):
            raise ValueError(f"{label} path {raw_str!r} must name a regular file")
        env_root = os.environ.get("CGS_LAB_INPUT_ROOT", "").strip()
        roots = []
        if env_root:
            for part in env_root.split(os.pathsep):
                if part.strip():
                    roots.append(Path(part.strip()).resolve())
        else:
            allowed_roots_opt = opt.get("allowed_roots")
            if isinstance(allowed_roots_opt, (list, tuple)):
                roots.extend(Path(str(r)).resolve() for r in allowed_roots_opt if str(r).strip())
            elif isinstance(allowed_roots_opt, str) and allowed_roots_opt.strip():
                roots.append(Path(allowed_roots_opt.strip()).resolve())

        cwd_res = Path.cwd().resolve()
        candidate = p if p.is_absolute() else (cwd_res / p)
        try:
            parent_res = candidate.parent.resolve(strict=True)
        except OSError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc

        open_target = parent_res / candidate.name
        effective_roots = roots if roots else [cwd_res]
        if not any(open_target.is_relative_to(r) for r in effective_roots):
            msg = (
                f"{label} path {p.name!r} is outside allowed input roots"
                if roots
                else f"{label} path {raw_str!r} escapes working directory"
            )
            raise ValueError(msg)

        if open_target.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {open_target.suffix!r})"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(open_target, flags)
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc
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
        return open_target.name, raw_bytes

    def _parse_absorber_catalog(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []

        def _norm(col):
            return re.sub(r"[^a-z0-9_]+", "", col.strip().lower())

        for line_no, raw_ln in enumerate(raw_text.splitlines(), start=1):
            s = raw_ln.strip()
            if not s or s.startswith("#"):
                continue
            if delim_opt == "auto":
                if "\t" in s:
                    parts = [p.strip() for p in s.split("\t")]
                elif "," in s:
                    parts = [p.strip() for p in s.split(",")]
                else:
                    parts = s.split()
            else:
                parts = [p.strip() for p in s.split(sep)] if sep is not None else s.split()
            parts = [p for p in parts if p != ""]
            if len(parts) < 2:
                continue
            if header is None:
                try:
                    float(parts[0])
                    raise ValueError("Absorber catalog must begin with a header row (e.g. log_nhi, z)")
                except ValueError as exc:
                    if "Absorber catalog must begin" in str(exc):
                        raise
                header = [_norm(c) for c in parts]
                continue
            if len(parts) != len(header):
                raise ValueError(f"Absorber catalog row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            nk = next((k for k in ("log_nhi", "logn", "log_n", "log_n_hi", "nhi") if k in rmap), None)
            if nk is None:
                raise ValueError(f"Absorber catalog header {header} must contain log_nhi (or logN / NHI)")
            zk = next((k for k in ("z", "redshift", "z_abs") if k in rmap), None)
            rk = next((k for k in ("r_kpc", "rho_kpc", "impact_kpc") if k in rmap), None)
            rok = next((k for k in ("r_over_rvir", "rho_over_rvir", "impact_rvir") if k in rmap), None)
            fk = next((k for k in ("log_f_nx", "log_f", "log_fn") if k in rmap), None)
            ik = next((k for k in ("absorber_id", "id", "name") if k in rmap), None)

            nhi_val = float(rmap[nk])
            if not math.isfinite(nhi_val):
                raise ValueError(f"Absorber catalog row {line_no} log_nhi is non-finite")
            if nhi_val > 30.0:
                nhi_val = math.log10(nhi_val)
            if not (10.0 <= nhi_val <= 24.0):
                raise ValueError(f"Absorber catalog row {line_no} log_nhi={nhi_val} outside [10, 24]")
            z_val = float(rmap[zk]) if zk is not None else z
            if not (math.isfinite(z_val) and 0.0 <= z_val <= 12.0):
                raise ValueError(f"Absorber catalog row {line_no} z={z_val} outside [0, 12]")

            r_over_rvir = None
            if rok is not None:
                r_over_rvir = float(rmap[rok])
            elif rk is not None:
                r_over_rvir = float(rmap[rk]) / r_vir_kpc
            if r_over_rvir is not None and not math.isfinite(r_over_rvir):
                raise ValueError(f"Absorber catalog row {line_no} radius is non-finite")

            obs_lf = float(rmap[fk]) if fk is not None else None
            if obs_lf is not None and not math.isfinite(obs_lf):
                raise ValueError(f"Absorber catalog row {line_no} log_f_nx is non-finite")

            rows.append({
                "absorber_id": rmap[ik] if ik else f"abs_{len(rows) + 1}",
                "log_nhi": round(nhi_val, 4),
                "z": round(z_val, 4),
                "r_over_rvir": round(r_over_rvir, 4) if r_over_rvir is not None else None,
                "obs_log_f_nx": round(obs_lf, 4) if obs_lf is not None else None,
            })
            if len(rows) >= 250:
                break
        if not rows:
            raise ValueError("Absorber catalog contains zero valid rows")
        return rows

    def _dx_dz(z_val):
        z_safe = max(0.0, float(z_val))
        if pyigm_cosm_xz is not None and planck18_cosmo is not None:
            return float(pyigm_cosm_xz(z_safe, cosmo=planck18_cosmo, flg_return=1))
        zp1 = 1.0 + max(-0.999999, z_val)
        return (zp1 * zp1) / math.sqrt(0.315 * zp1 ** 3 + 0.685)

    def _dl_dz_pmpc(z_val):
        zp1 = 1.0 + max(-0.999999, z_val)
        e_z = math.sqrt(0.315 * zp1 ** 3 + 0.685)
        return (299792.458 / 67.4) / (zp1 * e_z)

    def _horizon_pmpc(z_val):
        zp1 = 1.0 + max(-0.999999, z_val)
        e_z = math.sqrt(0.315 * zp1 ** 3 + 0.685)
        return (299792.458 / 67.4) / e_z

    def _w14_mfp_pmpc(z_val):
        z_safe = max(-0.999999, z_val)
        horizon = _horizon_pmpc(z_safe)
        raw = 37.0 * ((1.0 + z_safe) * 0.2) ** (-5.4)
        if not math.isfinite(raw) or raw <= 0.0:
            return horizon
        return (raw * horizon) / (raw + horizon)

    def _classify(log_nhi_val):
        if log_nhi_val < 16.2:
            return "ly_alpha_forest"
        if log_nhi_val < 17.2:
            return "plls"
        if log_nhi_val < 20.3:
            return "lls"
        return "dla"

    log(f"Running pyigm {pyigm_version} (cddf_model={cddf_model}, z={z})")

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        if cddf_model == "prochaska2014":
            try:
                fn_active = FNModel.default_model(use_mcmc=False)
            except TypeError:
                fn_active = FNModel.default_model()
            upstream_model_label = "FNModel.default_model"
            cddf_provenance = "upstream_pyigm"
        elif cddf_model == "inoue2014":
            fn_active = FNModel("Gamma", cosmo=planck18_cosmo)
            upstream_model_label = "FNModel('Gamma')"
            cddf_provenance = "upstream_pyigm"
        else:
            fn_active = None
            upstream_model_label = "DoublePowerLaw (analytic parameterization; not pyigm.FNModel)"
            cddf_provenance = "analytic_approximation"

    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    ln10 = math.log(10.0)
    sigma_ll = 6.30e-18
    omega_hi_prefactor_1e3 = (
        ((67.4 * 1.0e5) / 3.085677581491367e24)
        * 1.67262192369e-24
        / ((299792.458 * 1.0e5) * 8.532e-30)
    ) * 1.0e3

    z_clamped = {"on": False}
    fn_zmnx = tuple(getattr(fn_active, "zmnx", ()) or ())

    def _clamp_z_for_fn(z_eval):
        if len(fn_zmnx) == 2 and not fn_zmnx[0] <= z_eval <= fn_zmnx[1]:
            z_clamped["on"] = True
            z_eval = min(max(z_eval, fn_zmnx[0]), fn_zmnx[1])
        if getattr(fn_active, "mtype", None) == "Gamma":
            if z_eval <= 0.0:
                z_clamped["on"] = True
                z_eval = 1.0e-4
            for zcut in (1.2, 2.0, 4.7):
                if abs(z_eval - zcut) <= 1.0e-6:
                    z_eval = z_eval + 1.0e-5
                    break
        return z_eval

    def _eval_log_fnx(grid_arr, z_eval):
        if fn_active is not None:
            z_use = _clamp_z_for_fn(z_eval)
            raw_vals = np.asarray(fn_active.evaluate(grid_arr, z_use), dtype=float).reshape(-1)
            if cddf_model == "prochaska2014" and abs(gamma_z - 1.5) > 1.0e-6:
                dla_w = 1.0 / (1.0 + np.exp(-2.0 * (np.asarray(grid_arr, dtype=float) - 20.0)))
                delta_g = (gamma_z - 1.5) * (1.0 - 0.65 * dla_w)
                raw_vals = raw_vals + delta_g * math.log10((1.0 + max(-0.999999, z_use)) / 3.4)
            return raw_vals

        arr = np.asarray(grid_arr, dtype=float)
        log_f_star = -21.70 - 1.25 * (dpl_log_n_star - 20.5)
        x_d = arr - dpl_log_n_star
        delta_b = max(dpl_beta_2 - dpl_beta_1, 0.05)
        u_d = delta_b * x_d
        log10_denom = np.where(
            u_d > 20.0,
            u_d,
            np.where(u_d < -20.0, 0.0, np.log10(1.0 + 10.0 ** np.clip(u_d, -20.0, 20.0))),
        )
        z_shift = (gamma_z - 0.5) * 0.7 * math.log10((1.0 + max(-0.999999, z_eval)) / 3.4)
        return log_f_star - dpl_beta_1 * x_d - log10_denom + z_shift

    def _calc_lox(z_eval, lo, hi, steps=40):
        if fn_active is not None and (
            cddf_model == "inoue2014" or (cddf_model == "prochaska2014" and abs(gamma_z - 1.5) <= 1.0e-6)
        ):
            z_use = _clamp_z_for_fn(z_eval)
            return float(fn_active.calculate_lox(z_use, lo, NHI_max=hi))
        g = np.linspace(lo, hi, steps + 1)
        lf = _eval_log_fnx(g, z_eval)
        return float(max(0.0, trapz(ln10 * (10.0 ** (lf + g)), g)))

    def _calc_omega_hi_1e3(z_eval):
        g = np.linspace(19.0, 22.5, 71)
        lf = _eval_log_fnx(g, z_eval)
        val = omega_hi_prefactor_1e3 * float(trapz(ln10 * (10.0 ** (lf + 2.0 * g)), g))
        return float(min(max(val, 0.0), 100.0))

    def _calc_mfp_cddf_pmpc(z_eval):
        g = np.linspace(14.0, 22.0, 81)
        lf = _eval_log_fnx(g, z_eval)
        nhi = 10.0 ** g
        tau = nhi * sigma_ll
        absorp = np.where(tau > 50.0, 1.0, 1.0 - np.exp(-np.minimum(tau, 50.0)))
        tau_eff_dx = float(trapz(ln10 * (10.0 ** (lf + g)) * absorp, g))
        dxdz = _dx_dz(z_eval)
        dldz = _dl_dz_pmpc(z_eval)
        horizon = _horizon_pmpc(z_eval)
        kappa = (tau_eff_dx * dxdz) / dldz
        if kappa <= 1.0e-12:
            return horizon
        raw = 1.0 / kappa
        return float((raw * horizon) / (raw + horizon))

    grid = np.linspace(log_min, log_max, n_cddf_bins)
    log_fnx_arr = np.asarray(_eval_log_fnx(grid, z), dtype=float)
    dx_dz = _dx_dz(z)
    log_dx_dz = math.log10(dx_dz)
    cddf_curve = []
    for x_val, y_val in zip(grid.tolist(), log_fnx_arr.tolist()):
        cddf_curve.append({
            "log_nhi": round(float(x_val), 4),
            "log_f_nx": round(float(y_val), 5),
            "log_f_nz": round(float(y_val + log_dx_dz), 5),
            "regime": _classify(float(x_val)),
        })

    z_grid = np.linspace(z_min, z_max, n_z_bins)
    incidence_curve = []
    for zv in z_grid.tolist():
        zf = float(zv)
        z_dxdz = _dx_dz(zf)
        lx_plls = _calc_lox(zf, 16.2, 17.2, 24)
        lx_lls = _calc_lox(zf, 17.2, 20.3, 36)
        lx_dla = _calc_lox(zf, 20.3, 22.5, 32)
        incidence_curve.append({
            "z": round(zf, 4),
            "dx_dz": round(z_dxdz, 4),
            "l_z_plls": round(lx_plls * z_dxdz, 5),
            "l_z_lls": round(lx_lls * z_dxdz, 5),
            "l_z_dla": round(lx_dla * z_dxdz, 5),
            "omega_hi_1e3": round(_calc_omega_hi_1e3(zf), 5),
            "lambda_mfp_w14_pmpc": round(_w14_mfp_pmpc(zf), 3),
            "lambda_mfp_cddf_pmpc": round(_calc_mfp_cddf_pmpc(zf), 3),
        })

    # Radial CGM covering fraction profile
    if galaxy_pop == "quiescent":
        pop_core, pop_x50_shift, pop_nhi_shift = 0.76, -0.14, -0.45
    elif galaxy_pop == "all":
        pop_core, pop_x50_shift, pop_nhi_shift = 0.90, 0.0, 0.0
    else:
        pop_core, pop_x50_shift, pop_nhi_shift = 0.98, 0.08, 0.35

    z_boost = 0.22 * math.log10(1.0 + max(0.0, z))
    mass_shift = 0.18 * (log_mstar - 10.5)
    x50_base = min(max(1.18 - 0.145 * (log_nhi_threshold - 14.0) + pop_x50_shift + 0.06 * z_boost, 0.12), 1.85)
    width = 0.24 + 0.03 * min(abs(log_nhi_threshold - 14.0), 4.0)
    nhi_offset = 18.2 + pop_nhi_shift + z_boost + mass_shift

    def _eval_cgm_pt(x_r):
        log_med = min(max(nhi_offset - 3.25 * ((x_r + 0.12) ** 0.68), 12.0), 21.5)
        scatter = 0.72 + 0.18 * min(x_r, 1.5)
        fc_geom = pop_core / (1.0 + math.exp((x_r - x50_base) / width))
        fc_thresh = 1.0 / (1.0 + math.exp(-(log_med - log_nhi_threshold) / (0.65 * scatter)))
        fc = min(max(0.55 * fc_geom + 0.45 * pop_core * fc_thresh, 0.0), 1.0)
        return {
            "r_over_rvir": round(x_r, 4),
            "r_kpc": round(x_r * r_vir_kpc, 3),
            "covering_fraction": round(fc, 5),
            "log_nhi_median": round(log_med, 4),
        }

    cgm_profile = [_eval_cgm_pt(0.05 + i * (1.95 / 24.0)) for i in range(25)]
    fc_0p5 = _eval_cgm_pt(0.5)["covering_fraction"]
    fc_1p0 = _eval_cgm_pt(1.0)["covering_fraction"]

    lx_plls_now = _calc_lox(z, 16.2, 17.2, 32)
    lx_lls_now = _calc_lox(z, 17.2, 20.3, 48)
    lx_dla_now = _calc_lox(z, 20.3, 22.5, 40)
    omega_hi_now = round(_calc_omega_hi_1e3(z), 5)
    mfp_w14_now = round(_w14_mfp_pmpc(z), 3)
    mfp_cddf_now = round(_calc_mfp_cddf_pmpc(z), 3)
    log_f_lls = round(float(np.asarray(_eval_log_fnx(np.array([17.2]), z), dtype=float).ravel()[0]), 5)
    log_f_dla = round(float(np.asarray(_eval_log_fnx(np.array([20.3]), z), dtype=float).ravel()[0]), 5)

    catalog_results = []
    catalog_source = None
    above_count = 0
    cat_raw = inputs_map.get("absorber_catalog")
    if cat_raw is not None and str(cat_raw).strip():
        cat_name, cat_bytes = _read_confined_bytes(
            cat_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Absorber catalog"
        )
        try:
            cat_text = cat_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Absorber catalog must be UTF-8 text: {exc}") from exc
        cat_rows = _parse_absorber_catalog(cat_text)
        catalog_source = f"uploaded:{cat_name}"
        for row in cat_rows:
            model_lf = float(np.asarray(_eval_log_fnx(np.array([row["log_nhi"]]), row["z"]), dtype=float).ravel()[0])
            above = row["log_nhi"] >= log_nhi_threshold
            if above:
                above_count += 1
            entry = {
                "absorber_id": row["absorber_id"],
                "log_nhi": row["log_nhi"],
                "z": row["z"],
                "regime": _classify(row["log_nhi"]),
                "log_f_nx_model": round(model_lf, 5),
                "above_threshold": above,
                "r_over_rvir": row["r_over_rvir"],
                "obs_log_f_nx": row["obs_log_f_nx"],
                "residual_log_f_nx": (
                    round(row["obs_log_f_nx"] - model_lf, 5) if row["obs_log_f_nx"] is not None else None
                ),
            }
            catalog_results.append(entry)

    uploaded_fc = round(above_count / len(catalog_results), 5) if catalog_results else None

    if _plot_data is not None:
        _plot_data["cddf_curve"] = cddf_curve
        _plot_data["incidence_curve"] = incidence_curve
        _plot_data["catalog_results"] = catalog_results

    return {
        "toolkit": "pyigm",
        "pyigm_version": pyigm_version,
        "cddf_model": cddf_model,
        "cddf_provenance": cddf_provenance,
        "mfp_w14_provenance": "analytic_approximation (Worseck+2014 parameterization)",
        "cgm_profile_provenance": "analytic_approximation (empirical covering model)",
        "upstream_model": upstream_model_label,
        "redshift": round(z, 4),
        "fn_valid_z_range": list(fn_zmnx) or None,
        "z_clamped_to_fn_range": z_clamped["on"],
        "l_z_plls": round(lx_plls_now * dx_dz, 5),
        "l_z_lls": round(lx_lls_now * dx_dz, 5),
        "l_z_dla": round(lx_dla_now * dx_dz, 5),
        "omega_hi_1e3": omega_hi_now,
        "lambda_mfp_w14_pmpc": mfp_w14_now,
        "lambda_mfp_cddf_pmpc": mfp_cddf_now,
        "log_f_nx_at_lls": log_f_lls,
        "log_f_nx_at_dla": log_f_dla,
        "cgm_fc_at_0p5_rvir": fc_0p5,
        "cgm_fc_at_1p0_rvir": fc_1p0,
        "catalog_source": catalog_source,
        "catalog_evaluated": len(catalog_results),
        "uploaded_covering_fraction": uploaded_fc,
        "cddf_curve": cddf_curve,
        "incidence_curve": incidence_curve,
        "cgm_profile": cgm_profile,
        "catalog_results": catalog_results,
    }


def _figure(res, png_path, plot_data=None):
    import numpy as np

    cddf = res.get("cddf_curve") or []
    inc = res.get("incidence_curve") or []
    cat = res.get("catalog_results") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.4, 3.8), dpi=150)
        if cddf:
            ax0.plot([p["log_nhi"] for p in cddf], [p["log_f_nx"] for p in cddf], "-", color="#1f4e78", lw=1.8, label=res["cddf_model"])
        obs_pts = [(c["log_nhi"], c["obs_log_f_nx"]) for c in cat if c.get("obs_log_f_nx") is not None]
        if obs_pts:
            ax0.plot([p[0] for p in obs_pts], [p[1] for p in obs_pts], "o", ms=5, color="#d95f02", label="Uploaded")
        ax0.set_xlabel(r"$\log_{10}(N_{\rm HI} / {\rm cm}^{-2})$")
        ax0.set_ylabel(r"$\log_{10} f(N_{\rm HI}, X)$")
        ax0.set_title(f"pyigm CDDF (z={res['redshift']:.2f})")
        ax0.legend(frameon=False, fontsize=8)

        if inc:
            zs = [p["z"] for p in inc]
            ax1.plot(zs, [p["l_z_lls"] for p in inc], "-", color="#1b9e77", lw=1.6, label=r"$l(z)_{\rm LLS}$")
            ax1.plot(zs, [p["l_z_dla"] for p in inc], "--", color="#7570b3", lw=1.6, label=r"$l(z)_{\rm DLA}$")
        ax1.set_xlabel("Redshift z")
        ax1.set_ylabel(r"Cosmic incidence $l(z)$")
        ax1.set_title(f"MFP = {res['lambda_mfp_cddf_pmpc']:.1f} pMpc")
        ax1.legend(frameon=False, fontsize=8)
        fig.tight_layout()
        fig.savefig(png_path)
        plt.close(fig)
        return
    except ImportError:
        pass

    import struct
    import zlib
    from pathlib import Path

    w_px, h_px = 640, 360
    img = np.full((h_px, w_px, 3), 255, dtype=np.uint8)
    pad_l, pad_r, pad_t, pad_b = 56, 28, 28, 42
    img[pad_t, pad_l : w_px - pad_r] = (80, 90, 105)
    img[h_px - pad_b, pad_l : w_px - pad_r] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, pad_l] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, w_px - pad_r] = (80, 90, 105)
    if cddf:
        xs = np.array([p["log_nhi"] for p in cddf], dtype=float)
        ys = np.array([p["log_f_nx"] for p in cddf], dtype=float)
        x0, x1 = float(xs.min()), max(float(xs.max()), float(xs.min()) + 1e-6)
        y0, y1 = float(ys.min()), max(float(ys.max()), float(ys.min()) + 1e-6)
        pw = w_px - pad_l - pad_r
        ph = h_px - pad_t - pad_b
        pts = [
            (
                int(round(pad_l + (xv - x0) / (x1 - x0) * pw)),
                int(round(h_px - pad_b - (yv - y0) / (y1 - y0) * ph)),
            )
            for xv, yv in zip(xs, ys)
        ]
        for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
            n_s = max(abs(bx - ax), abs(by - ay), 1)
            for px, py in zip(np.linspace(ax, bx, n_s + 1).astype(int), np.linspace(ay, by, n_s + 1).astype(int)):
                img[max(0, py - 1) : min(h_px, py + 2), max(0, px - 1) : min(w_px, px + 2)] = (31, 78, 120)

    raw = b"".join(b"\x00" + img[row].tobytes() for row in range(h_px))

    def _chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w_px, h_px, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")
    Path(png_path).write_bytes(png_bytes)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze(ctx, inputs, options):
    ctx.progress(None, f"running pyigm ({options['cddf_model']}, z={options['redshift']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    engine_scope = (
        "IGM/CGM absorber statistics (pyigm.FNModel CDDF/l(X); analytic W14 MFP & CGM covering)"
        if res["cddf_provenance"] == "upstream_pyigm"
        else "IGM/CGM absorber statistics (analytic DPL CDDF, W14 MFP & CGM covering)"
    )
    ctx.engine(engine_scope, "pyigm", res["pyigm_version"], module="pyigm")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    z_range_str = (
        f"[{res['fn_valid_z_range'][0]}, {res['fn_valid_z_range'][1]}]"
        if res["fn_valid_z_range"]
        else "N/A"
    )
    sum_rows = [
        ["CDDF model", res["cddf_model"], ""],
        ["CDDF provenance", res["cddf_provenance"], ""],
        ["Upstream model", res["upstream_model"], ""],
        ["Redshift z", res["redshift"], ""],
        ["FNModel valid z range", z_range_str, ""],
        ["z clamped to FNModel range", str(res["z_clamped_to_fn_range"]).lower(), ""],
        ["l(z) pLLS", res["l_z_plls"], ""],
        ["l(z) LLS", res["l_z_lls"], ""],
        ["l(z) DLA", res["l_z_dla"], ""],
        ["Omega_HI x 10^3", res["omega_hi_1e3"], ""],
        ["lambda_mfp (W14 analytic)", res["lambda_mfp_w14_pmpc"], "pMpc"],
        ["lambda_mfp (CDDF)", res["lambda_mfp_cddf_pmpc"], "pMpc"],
        ["CGM f_c (0.5 R_vir, analytic)", res["cgm_fc_at_0p5_rvir"], ""],
        ["Catalog absorbers", res["catalog_evaluated"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "pyigm summary")

    cddf_cols = [
        {"id": "log_nhi", "label": "log10(N_HI)", "unit": "cm^-2"},
        {"id": "log_f_nx", "label": "log10 f(N_HI, X)"},
        {"id": "log_f_nz", "label": "log10 f(N_HI, z)"},
        {"id": "regime", "label": "Regime"},
    ]
    rel = ctx.write_json(
        "cddf.json",
        _table(cddf_cols, [[r[c["id"]] for c in cddf_cols] for r in res["cddf_curve"]]),
    )
    ctx.artifact("table", rel, "pyigm H I CDDF")

    inc_cols = [
        {"id": "z", "label": "Redshift z"},
        {"id": "l_z_plls", "label": "l(z) pLLS"},
        {"id": "l_z_lls", "label": "l(z) LLS"},
        {"id": "l_z_dla", "label": "l(z) DLA"},
        {"id": "omega_hi_1e3", "label": "Omega_HI x 10^3"},
        {"id": "lambda_mfp_cddf_pmpc", "label": "lambda_mfp", "unit": "pMpc"},
    ]
    rel = ctx.write_json(
        "incidence.json",
        _table(inc_cols, [[r[c["id"]] for c in inc_cols] for r in res["incidence_curve"]]),
    )
    ctx.artifact("table", rel, "pyigm redshift evolution")

    cat_cols = [
        {"id": "absorber_id", "label": "Absorber"},
        {"id": "log_nhi", "label": "log10(N_HI)"},
        {"id": "z", "label": "z"},
        {"id": "regime", "label": "Regime"},
        {"id": "log_f_nx_model", "label": "Model log10 f(N,X)"},
        {"id": "above_threshold", "label": "Above threshold"},
    ]
    rel = ctx.write_json(
        "catalog.json",
        _table(cat_cols, [[r[c["id"]] for c in cat_cols] for r in res["catalog_results"]]),
    )
    ctx.artifact("table", rel, "pyigm absorber evaluation")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.88, "plotting pyigm CDDF & evolution")
        try:
            _figure(res, ctx.out_dir / "pyigm.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/pyigm.png", "pyigm CDDF & evolution")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "pyigm_version": res["pyigm_version"],
        "cddf_model": res["cddf_model"],
        "l_z_lls": res["l_z_lls"],
        "omega_hi_1e3": res["omega_hi_1e3"],
        "lambda_mfp_cddf_pmpc": res["lambda_mfp_cddf_pmpc"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with pyigm directly."""
    src = inspect.getsource(_install_imp_shim) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight pyigm lab run directly.\n\n'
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
        "    print('l_z_lls =', res['l_z_lls'], 'omega_hi_1e3 =', res['omega_hi_1e3'])\n"
    )
