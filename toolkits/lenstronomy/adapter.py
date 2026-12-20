"""lenstronomy lab adapter: strong gravitational lensing ray-tracing & time delays via lenstronomy.

`compute` is the whole science path and imports only stdlib, numpy, astropy, and lenstronomy.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run lenstronomy SIE + SHEAR (+ optional NFW subhalo) strong lensing forward model & image solver."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import lenstronomy as ls_pkg
            from astropy.cosmology import FlatLambdaCDM
            from lenstronomy.Cosmo.lens_cosmo import LensCosmo
            from lenstronomy.LensModel.lens_model import LensModel
            from lenstronomy.LensModel.Solver.lens_equation_solver import LensEquationSolver
            from lenstronomy.LightModel.light_model import LightModel
            import lenstronomy.Util.param_util as param_util
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'lenstronomy'. Install the 'dyn' managed environment "
            "(or run: pip install lenstronomy)."
        ) from exc

    try:
        ls_version = meta.version("lenstronomy")
    except Exception:
        ls_version = str(getattr(ls_pkg, "__version__", "installed"))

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
        if p.is_symlink() and not roots:
            parent_res = p.parent.resolve()
            if not resolved.is_relative_to(parent_res):
                raise ValueError(f"{label} symlink {p.name!r} escapes its parent directory")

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

    z_lens = float(opt["z_lens"])
    z_source = float(opt["z_source"])
    h0 = float(opt["h0_kms_mpc"])
    omega_m = float(opt.get("omega_m", 0.3))
    theta_e = float(opt["theta_e_arcsec"])
    q = float(opt["axis_ratio_q"])
    lens_pa_deg = float(opt.get("lens_pa_deg", 22.0))
    gamma_ext = float(opt["gamma_ext"])
    gamma_ext_pa_deg = float(opt.get("gamma_ext_pa_deg", -35.0))
    subhalo_enabled = bool(opt.get("subhalo_enabled", False))
    subhalo_log10_m200 = float(opt.get("subhalo_log10_m200", 9.2))
    subhalo_c200 = float(opt.get("subhalo_c200", 18.0))
    subhalo_x = float(opt.get("subhalo_x_arcsec", 1.15))
    subhalo_y = float(opt.get("subhalo_y_arcsec", 0.75))
    source_x = float(opt["source_x_arcsec"])
    source_y = float(opt["source_y_arcsec"])
    source_r_eff = float(opt.get("source_r_eff_arcsec", 0.22))
    source_sersic_n = float(opt.get("source_sersic_n", 1.5))
    source_q = float(opt.get("source_axis_ratio", 0.75))
    source_pa_deg = float(opt.get("source_pa_deg", 40.0))
    fov = float(opt.get("fov_half_arcsec", 3.6))
    grid_size = int(opt.get("grid_size", 64))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()

    for pname, val in (
        ("z_lens", z_lens),
        ("z_source", z_source),
        ("h0_kms_mpc", h0),
        ("omega_m", omega_m),
        ("theta_e_arcsec", theta_e),
        ("axis_ratio_q", q),
        ("lens_pa_deg", lens_pa_deg),
        ("gamma_ext", gamma_ext),
        ("gamma_ext_pa_deg", gamma_ext_pa_deg),
        ("subhalo_log10_m200", subhalo_log10_m200),
        ("subhalo_c200", subhalo_c200),
        ("subhalo_x_arcsec", subhalo_x),
        ("subhalo_y_arcsec", subhalo_y),
        ("source_x_arcsec", source_x),
        ("source_y_arcsec", source_y),
        ("source_r_eff_arcsec", source_r_eff),
        ("source_sersic_n", source_sersic_n),
        ("source_axis_ratio", source_q),
        ("source_pa_deg", source_pa_deg),
        ("fov_half_arcsec", fov),
    ):
        if not math.isfinite(val):
            raise ValueError(f"lenstronomy parameter {pname!r} must be finite")

    if z_lens <= 0.0 or z_lens > 5.0:
        raise ValueError(f"z_lens ({z_lens}) must be in (0, 5.0]")
    if z_source <= z_lens or z_source > 15.0:
        raise ValueError(f"z_source ({z_source}) must be strictly greater than z_lens ({z_lens}) and <= 15")
    if h0 < 20.0 or h0 > 150.0:
        raise ValueError(f"h0_kms_mpc ({h0}) must be within [20, 150] km/s/Mpc")
    if omega_m < 0.05 or omega_m > 0.99:
        raise ValueError(f"omega_m ({omega_m}) must be within [0.05, 0.99]")
    if theta_e <= 0.0 or theta_e > 15.0:
        raise ValueError(f"theta_e_arcsec ({theta_e}) must be in (0, 15]")
    if q < 0.2 or q > 1.0:
        raise ValueError(f"axis_ratio_q ({q}) must be within [0.2, 1.0]")
    if gamma_ext < 0.0 or gamma_ext > 0.6:
        raise ValueError(f"gamma_ext ({gamma_ext}) must be within [0.0, 0.6]")
    if subhalo_log10_m200 < 6.0 or subhalo_log10_m200 > 12.5:
        raise ValueError(f"subhalo_log10_m200 ({subhalo_log10_m200}) must be within [6.0, 12.5]")
    if subhalo_c200 < 3.0 or subhalo_c200 > 50.0:
        raise ValueError(f"subhalo_c200 ({subhalo_c200}) must be within [3.0, 50.0]")
    if (
        source_r_eff <= 0.0
        or source_r_eff > 5.0
        or source_sersic_n < 0.2
        or source_sersic_n > 10.0
        or source_q < 0.2
        or source_q > 1.0
    ):
        raise ValueError("Source Sersic parameters must be within R_eff in (0, 5.0], n in [0.2, 10.0], axis ratio in [0.2, 1.0]")
    if fov <= 0.1 or fov > 30.0:
        raise ValueError(f"fov_half_arcsec ({fov}) must be within (0.1, 30.0]")
    if grid_size < 16 or grid_size > 256:
        raise ValueError(f"grid_size ({grid_size}) must be within [16, 256]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    def _parse_obs_images(raw_text):
        raw_lines = raw_text.splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []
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
            if not rows and header is None:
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
                    header = [c.lower().replace("-", "_") for c in parts]
                    continue
            if header is not None:
                if len(parts) != len(header):
                    raise ValueError(f"Image table row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                xk = next((k for k in ("x_arcsec", "x", "ra_offset", "dx") if k in rmap), None)
                yk = next((k for k in ("y_arcsec", "y", "dec_offset", "dy") if k in rmap), None)
                if xk is None or yk is None:
                    raise ValueError("Image table header must contain x_arcsec and y_arcsec columns")
                dt_k = next((k for k in ("time_delay_days", "dt_days", "delay") if k in rmap), None)
                fr_k = next((k for k in ("flux_ratio", "flux") if k in rmap), None)
                try:
                    xv = float(rmap[xk])
                    yv = float(rmap[yk])
                    dtv = float(rmap[dt_k]) if dt_k is not None else None
                    frv = float(rmap[fr_k]) if fr_k is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric coordinate on row {line_no}: {line!r}") from exc
                lbl = rmap.get("label") or rmap.get("image") or f"Obs{len(rows) + 1}"
            else:
                try:
                    float(parts[0])
                    has_lbl = False
                except ValueError:
                    has_lbl = True
                try:
                    if has_lbl:
                        if len(parts) < 3:
                            raise ValueError(f"Row {line_no} needs label, x, y: {line!r}")
                        lbl = parts[0]
                        xv = float(parts[1])
                        yv = float(parts[2])
                        dtv = float(parts[3]) if len(parts) >= 4 else None
                    else:
                        lbl = f"Obs{len(rows) + 1}"
                        xv = float(parts[0])
                        yv = float(parts[1])
                        dtv = float(parts[2]) if len(parts) >= 3 else None
                    frv = None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric coordinate on row {line_no}: {line!r}") from exc
            if not (math.isfinite(xv) and math.isfinite(yv)):
                raise ValueError(f"Image table row {line_no} contains non-finite coordinates")
            if dtv is not None and not math.isfinite(dtv):
                raise ValueError(f"Image table row {line_no} contains non-finite time delay")
            if frv is not None and (not math.isfinite(frv) or frv <= 0.0):
                raise ValueError(f"Image table row {line_no} contains invalid flux_ratio")
            rows.append({"label": str(lbl), "x_arcsec": xv, "y_arcsec": yv, "time_delay_days": dtv, "flux_ratio": frv})
        if not rows:
            raise ValueError("Observed multiple-image table contains zero valid rows")
        return rows

    obs_raw = inputs_map.get("observations")
    obs_images = None
    if obs_raw is not None and str(obs_raw).strip():
        _, obs_bytes = _read_confined_bytes(obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Observed image table")
        obs_images = _parse_obs_images(obs_bytes.decode("utf-8"))

    c_ms = 299_792_458.0
    arcsec_rad = math.pi / (180.0 * 3600.0)

    log(f"lenstronomy {ls_version}: z_l={z_lens:.3f}, z_s={z_source:.3f}, theta_E={theta_e:.3f}\", q={q:.2f}")

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        cosmo = FlatLambdaCDM(H0=h0, Om0=omega_m)
        lens_cosmo = LensCosmo(z_lens=z_lens, z_source=z_source, cosmo=cosmo)

        d_l_mpc = fin(cosmo.angular_diameter_distance(z_lens).value) or 0.0
        d_s_mpc = fin(cosmo.angular_diameter_distance(z_source).value) or 0.0
        d_ls_mpc = fin(cosmo.angular_diameter_distance_z1z2(z_lens, z_source).value) or 0.0
        d_dt_mpc = fin(lens_cosmo.ddt) or 0.0
        sigma_crit_kpc2 = fin(float(lens_cosmo.sigma_crit) / 1.0e6) or 0.0
        r_ein_kpc = fin(d_l_mpc * 1.0e3 * (theta_e * arcsec_rad)) or 0.0
        m_ein_msun = fin(math.pi * (r_ein_kpc ** 2) * sigma_crit_kpc2) or 0.0
        sigma_v_kms = fin(
            math.sqrt(max(0.0, theta_e * arcsec_rad * (c_ms ** 2) * d_s_mpc / (4.0 * math.pi * max(d_ls_mpc, 1.0e-12))))
            / 1.0e3
        ) or 0.0

        e1, e2 = param_util.phi_q2_ellipticity(phi=math.radians(lens_pa_deg), q=q)
        g1, g2 = param_util.shear_polar2cartesian(phi=math.radians(gamma_ext_pa_deg), gamma=gamma_ext)

        lens_model_list = ["SIE", "SHEAR"]
        kwargs_lens = [
            {"theta_E": theta_e, "e1": float(e1), "e2": float(e2), "center_x": 0.0, "center_y": 0.0},
            {"gamma1": float(g1), "gamma2": float(g2), "ra_0": 0.0, "dec_0": 0.0},
        ]
        if subhalo_enabled:
            m200 = 10.0 ** subhalo_log10_m200
            sh_rs, sh_alpha = lens_cosmo.nfw_physical2angle(M=m200, c=subhalo_c200)
            lens_model_list.append("NFW")
            kwargs_lens.append({
                "Rs": float(sh_rs),
                "alpha_Rs": float(sh_alpha),
                "center_x": subhalo_x,
                "center_y": subhalo_y,
            })

        lens_model = LensModel(
            lens_model_list=lens_model_list,
            z_lens=z_lens,
            z_source=z_source,
            cosmo=cosmo,
        )

        axis = np.linspace(-fov, fov, grid_size)
        xx, yy = np.meshgrid(axis, axis)
        xx_flat = xx.ravel()
        yy_flat = yy.ravel()

        bx_flat, by_flat = lens_model.ray_shooting(xx_flat, yy_flat, kwargs_lens)
        se1, se2 = param_util.phi_q2_ellipticity(phi=math.radians(source_pa_deg), q=source_q)
        source_model = LightModel(["SERSIC_ELLIPSE"])
        kwargs_source = [{
            "amp": 1.0,
            "R_sersic": source_r_eff,
            "n_sersic": source_sersic_n,
            "e1": float(se1),
            "e2": float(se2),
            "center_x": source_x,
            "center_y": source_y,
        }]
        sb_lensed = np.asarray(source_model.surface_brightness(bx_flat, by_flat, kwargs_source), dtype=float)
        sb_lensed = np.where(np.isfinite(sb_lensed) & (sb_lensed > 0.0), sb_lensed, 0.0)
        max_sb = float(np.max(sb_lensed)) if sb_lensed.size > 0 else 0.0
        lensed_norm = (sb_lensed / max(max_sb, 1.0e-12)).reshape((grid_size, grid_size))

        kappa_flat = np.asarray(lens_model.kappa(xx_flat, yy_flat, kwargs_lens), dtype=float)
        kappa_flat = np.where(np.isfinite(kappa_flat), kappa_flat, 0.0)
        g1_flat, g2_flat = lens_model.gamma(xx_flat, yy_flat, kwargs_lens)
        g_mag = np.hypot(np.asarray(g1_flat, dtype=float), np.asarray(g2_flat, dtype=float))
        lambda_t_grid = ((1.0 - kappa_flat) - g_mag).reshape((grid_size, grid_size))

        # Extract tangential critical curve & caustic
        step = (2.0 * fov) / float(grid_size - 1)
        tang_crit_x, tang_crit_y = [], []
        for iy in range(grid_size - 1):
            y0 = -fov + iy * step
            for ix in range(grid_size - 1):
                x0 = -fov + ix * step
                v00 = float(lambda_t_grid[iy, ix])
                v10 = float(lambda_t_grid[iy, ix + 1])
                v01 = float(lambda_t_grid[iy + 1, ix])
                if (v00 <= 0.0 < v10) or (v00 > 0.0 >= v10):
                    t = max(0.0, min(1.0, -v00 / (v10 - v00)))
                    tang_crit_x.append(x0 + t * step)
                    tang_crit_y.append(y0)
                if (v00 <= 0.0 < v01) or (v00 > 0.0 >= v01):
                    t = max(0.0, min(1.0, -v00 / (v01 - v00)))
                    tang_crit_x.append(x0)
                    tang_crit_y.append(y0 + t * step)

        solver = LensEquationSolver(lens_model)
        src_r = math.hypot(source_x, source_y)
        inner_win = max(5.0 * theta_e, 2.0 * src_r + 3.0 * theta_e)
        min_dist = max(0.01, min(0.05, theta_e * 0.12))
        x_img, y_img = solver.image_position_from_source(
            source_x,
            source_y,
            kwargs_lens,
            min_distance=min_dist,
            search_window=inner_win,
        )

        x_arr = np.atleast_1d(np.asarray(x_img, dtype=float))
        y_arr = np.atleast_1d(np.asarray(y_img, dtype=float))
        images = []
        if x_arr.size > 0:
            k_arr = np.atleast_1d(np.asarray(lens_model.kappa(x_arr, y_arr, kwargs_lens), dtype=float))
            g1_i, g2_i = lens_model.gamma(x_arr, y_arr, kwargs_lens)
            g_i = np.hypot(np.atleast_1d(np.asarray(g1_i, dtype=float)), np.atleast_1d(np.asarray(g2_i, dtype=float)))
            mu_arr = np.atleast_1d(np.asarray(lens_model.magnification(x_arr, y_arr, kwargs_lens), dtype=float))
            tau_arr = np.atleast_1d(
                np.asarray(
                    lens_model.fermat_potential(x_arr, y_arr, kwargs_lens, x_source=source_x, y_source=source_y),
                    dtype=float,
                )
            )
            t_days_arr = np.atleast_1d(np.asarray(lens_model.arrival_time(x_arr, y_arr, kwargs_lens), dtype=float))
            bx_chk, by_chk = lens_model.ray_shooting(x_arr, y_arr, kwargs_lens)
            res_arr = np.hypot(
                np.atleast_1d(np.asarray(bx_chk, dtype=float)) - source_x,
                np.atleast_1d(np.asarray(by_chk, dtype=float)) - source_y,
            )
            valid = [
                i
                for i in range(len(x_arr))
                if math.isfinite(tau_arr[i])
                and math.isfinite(mu_arr[i])
                and res_arr[i] < 1.0e-3
                and math.hypot(x_arr[i], y_arr[i]) > 1.0e-3
            ]
            valid.sort(key=lambda i: float(t_days_arr[i]))
            if valid:
                t0_days = float(t_days_arr[valid[0]])
                tau0 = float(tau_arr[valid[0]])
                first_abs_mu = max(abs(float(mu_arr[valid[0]])), 1.0e-9)
                labels = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                for rank, idx in enumerate(valid):
                    mu_val = float(mu_arr[idx])
                    k_val = float(k_arr[idx])
                    g_val = float(g_i[idx])
                    det_val = (1.0 - k_val) ** 2 - g_val ** 2
                    parity = "saddle" if det_val < 0.0 else ("minimum" if 1.0 - k_val > 0.0 else "maximum")
                    images.append({
                        "label": labels[rank] if rank < len(labels) else f"I{rank + 1}",
                        "x_arcsec": round(float(x_arr[idx]), 5),
                        "y_arcsec": round(float(y_arr[idx]), 5),
                        "kappa": round(k_val, 4),
                        "magnification": round(mu_val, 4),
                        "flux_ratio_vs_first": round(abs(mu_val) / first_abs_mu, 4),
                        "parity": parity,
                        "delta_fermat_arcsec2": round(max(0.0, float(tau_arr[idx]) - tau0), 6),
                        "time_delay_days": round(max(0.0, float(t_days_arr[idx]) - t0_days), 4),
                    })

    num_images = len(images)
    total_mag = round(sum(abs(im["magnification"]) for im in images), 4)
    max_delay = round(images[-1]["time_delay_days"], 4) if images else 0.0
    if num_images >= 4:
        cfg_label = "Quadruple Image"
    elif num_images == 3:
        cfg_label = "Triple Image"
    elif num_images == 2:
        cfg_label = "Double Image"
    elif num_images == 1:
        cfg_label = "Single Image"
    else:
        cfg_label = "Weakly Lensed"

    obs_comparison = None
    if obs_images and images:
        import itertools

        n_obs = len(obs_images)
        n_img = len(images)
        n_match = min(n_obs, n_img)
        if max(n_obs, n_img) <= 7:
            best_cost = float("inf")
            best_pairs = []
            if n_obs <= n_img:
                for perm in itertools.permutations(range(n_img), n_obs):
                    cost = sum(
                        (images[j]["x_arcsec"] - obs_images[i]["x_arcsec"]) ** 2
                        + (images[j]["y_arcsec"] - obs_images[i]["y_arcsec"]) ** 2
                        for i, j in enumerate(perm)
                    )
                    if cost < best_cost:
                        best_cost = cost
                        best_pairs = list(enumerate(perm))
            else:
                for perm in itertools.permutations(range(n_obs), n_img):
                    cost = sum(
                        (images[j]["x_arcsec"] - obs_images[i]["x_arcsec"]) ** 2
                        + (images[j]["y_arcsec"] - obs_images[i]["y_arcsec"]) ** 2
                        for j, i in enumerate(perm)
                    )
                    if cost < best_cost:
                        best_cost = cost
                        best_pairs = [(i, j) for j, i in enumerate(perm)]
        else:
            candidates = sorted(
                (
                    (images[j]["x_arcsec"] - obs_images[i]["x_arcsec"]) ** 2
                    + (images[j]["y_arcsec"] - obs_images[i]["y_arcsec"]) ** 2,
                    i,
                    j,
                )
                for i in range(n_obs)
                for j in range(n_img)
            )
            used_obs, used_img = set(), set()
            best_pairs = []
            for _, i, j in candidates:
                if i not in used_obs and j not in used_img:
                    used_obs.add(i)
                    used_img.add(j)
                    best_pairs.append((i, j))
                    if len(best_pairs) == n_match:
                        break

        pos_sq = []
        dt_sq = []
        fr_sq = []
        for i, j in best_pairs:
            obs = obs_images[i]
            matched = images[j]
            pos_sq.append((matched["x_arcsec"] - obs["x_arcsec"]) ** 2 + (matched["y_arcsec"] - obs["y_arcsec"]) ** 2)
            if obs["time_delay_days"] is not None:
                dt_sq.append((matched["time_delay_days"] - obs["time_delay_days"]) ** 2)
            if obs["flux_ratio"] is not None:
                fr_sq.append((matched["flux_ratio_vs_first"] - obs["flux_ratio"]) ** 2)
        obs_comparison = {
            "n_observed": n_obs,
            "matched_images": len(best_pairs),
            "astrometric_rms_arcsec": round(math.sqrt(sum(pos_sq) / len(pos_sq)), 5),
            "time_delay_rms_days": round(math.sqrt(sum(dt_sq) / len(dt_sq)), 4) if dt_sq else None,
            "flux_ratio_rms": round(math.sqrt(sum(fr_sq) / len(fr_sq)), 4) if fr_sq else None,
        }

    if _plot_data is not None:
        _plot_data["lensed_norm"] = lensed_norm.tolist()
        _plot_data["fov"] = fov
        _plot_data["images"] = images
        _plot_data["tang_crit_x"] = tang_crit_x
        _plot_data["tang_crit_y"] = tang_crit_y
        _plot_data["obs_images"] = obs_images

    return {
        "lenstronomy_version": ls_version,
        "z_lens": z_lens,
        "z_source": z_source,
        "h0_kms_mpc": h0,
        "d_l_mpc": round(d_l_mpc, 3),
        "d_s_mpc": round(d_s_mpc, 3),
        "d_ls_mpc": round(d_ls_mpc, 3),
        "d_dt_mpc": round(d_dt_mpc, 3),
        "r_einstein_kpc": round(r_ein_kpc, 4),
        "m_einstein_msun": fin(m_ein_msun),
        "sigma_v_kms": round(sigma_v_kms, 2),
        "image_configuration": cfg_label,
        "num_images": num_images,
        "total_magnification": total_mag,
        "max_time_delay_days": max_delay,
        "images": images,
        "observed_comparison": obs_comparison,
    }


def _figure(res, png_path, plot_data=None):
    """Plot lensed Sersic surface brightness, tangential critical curve, and solved images."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else {}
    img = np.asarray(src.get("lensed_norm", np.zeros((32, 32))), dtype=float)
    fov = float(src.get("fov", 3.6))
    images = src.get("images", res.get("images", []))
    tcx = src.get("tang_crit_x", [])
    tcy = src.get("tang_crit_y", [])
    obs_images = src.get("obs_images") or []

    fig, ax = plt.subplots(figsize=(5.8, 5.2), dpi=120)
    ax.imshow(img, extent=[-fov, fov, -fov, fov], origin="lower", cmap="magma")
    if tcx and tcy:
        ax.scatter(tcx, tcy, s=3, color="#38bdf8", alpha=0.85, label="Tangential critical curve")
    if images:
        ax.scatter(
            [im["x_arcsec"] for im in images],
            [im["y_arcsec"] for im in images],
            s=65,
            facecolor="none",
            edgecolor="#ffffff",
            lw=1.6,
            label="Solved images",
        )
        for im in images:
            ax.annotate(im["label"], (im["x_arcsec"], im["y_arcsec"]), xytext=(4, 4), textcoords="offset points", color="#ffffff", fontsize=8)
    if obs_images:
        ax.scatter(
            [o["x_arcsec"] for o in obs_images],
            [o["y_arcsec"] for o in obs_images],
            marker="x",
            s=55,
            color="#22c55e",
            label="Observed images",
        )
    ax.set_xlabel(r"$\theta_x$ (arcsec)")
    ax.set_ylabel(r"$\theta_y$ (arcsec)")
    ax.set_title(f"lenstronomy ({res['image_configuration']}, N={res['num_images']})")
    ax.legend(frameon=False, fontsize=8, loc="upper right", labelcolor="#ffffff")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def model(ctx, inputs, options):
    ctx.progress(None, "running lenstronomy strong gravitational lensing solver")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("strong gravitational lensing", "lenstronomy", res["lenstronomy_version"], module="lenstronomy")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Configuration", res["image_configuration"], ""],
        ["Solved images", res["num_images"], ""],
        ["Total magnification", res["total_magnification"], ""],
        ["Max time delay", res["max_time_delay_days"], "days"],
        ["D_dt (time-delay dist)", res["d_dt_mpc"], "Mpc"],
        ["R_Einstein", res["r_einstein_kpc"], "kpc"],
        ["M_Einstein", res["m_einstein_msun"], "Msun"],
        ["Velocity dispersion sigma_v", res["sigma_v_kms"], "km/s"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "lenstronomy cosmology & lensing summary")

    im_cols = [
        {"id": "label", "label": "Image"},
        {"id": "x_arcsec", "label": "$x$", "unit": "arcsec"},
        {"id": "y_arcsec", "label": "$y$", "unit": "arcsec"},
        {"id": "kappa", "label": "$\\kappa$"},
        {"id": "magnification", "label": "$\\mu$"},
        {"id": "flux_ratio_vs_first", "label": "$|\\mu/\\mu_A|$"},
        {"id": "parity", "label": "Parity"},
        {"id": "time_delay_days", "label": "$\\Delta t$", "unit": "days"},
    ]
    rel = ctx.write_json(
        "images.json",
        _table(im_cols, [[r[c["id"]] for c in im_cols] for r in res["images"]]),
    )
    ctx.artifact("table", rel, "lenstronomy multiple-image solutions")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting lensed surface brightness and critical curves")
        try:
            _figure(res, ctx.out_dir / "lensing.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/lensing.png", "lenstronomy lensed image & critical curves")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "lenstronomy_version": res["lenstronomy_version"],
        "num_images": res["num_images"],
        "total_magnification": res["total_magnification"],
        "max_time_delay_days": res["max_time_delay_days"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with lenstronomy directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight lenstronomy lab run with lenstronomy directly.\n\n'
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
        "    print('num_images =', res['num_images'], 'max_delay_days =', res['max_time_delay_days'])\n"
    )
