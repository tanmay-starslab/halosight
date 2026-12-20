"""pPXF lab adapter: full-spectrum stellar kinematics and nebular emission fitting via ppxf.

`compute` is the whole science path and imports only stdlib, numpy, and ppxf (plus astropy for FITS).
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run ppxf.ppxf.ppxf full-spectrum kinematics on an uploaded or synthetic optical spectrum."""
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
            import ppxf as ppxf_pkg
            from ppxf import ppxf_util
            from ppxf.ppxf import ppxf as PpxfSolver
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'ppxf'. Install the 'ppxf' managed environment "
            "(or run: pip install ppxf)."
        ) from exc

    try:
        ppxf_version = meta.version("ppxf")
    except Exception:
        ppxf_version = str(getattr(ppxf_pkg, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"spectrum": str(inputs)}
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

        suffix = resolved.suffix.lower()
        if suffix not in allowed_exts:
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
        return resolved.name, suffix, raw_bytes

    velscale_kms = float(opt["velscale_kms"])
    moments = int(opt["moments"])
    degree = int(opt["degree"])
    mdegree = int(opt["mdegree"])
    fit_gas = bool(opt.get("fit_gas", True))
    tie_gas = bool(opt.get("tie_gas_kinematics", False))
    v_init = float(opt["start_v_kms"])
    sig_init = float(opt["start_sigma_kms"])
    gv_init = float(opt.get("start_gas_v_kms", v_init))
    gs_init = float(opt.get("start_gas_sigma_kms", min(sig_init, 100.0)))
    snr_synth = float(opt.get("snr_synthetic", 45.0))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("velscale_kms", velscale_kms),
        ("start_v_kms", v_init),
        ("start_sigma_kms", sig_init),
        ("start_gas_v_kms", gv_init),
        ("start_gas_sigma_kms", gs_init),
        ("snr_synthetic", snr_synth),
    ):
        if not math.isfinite(val):
            raise ValueError(f"pPXF parameter {pname!r} must be finite")

    if velscale_kms < 10.0 or velscale_kms > 300.0:
        raise ValueError(f"velscale_kms ({velscale_kms}) must be within [10, 300] km/s")
    if moments not in (2, 3, 4):
        raise ValueError(f"moments ({moments}) must be 2, 3, or 4")
    if degree < -1 or degree > 12:
        raise ValueError(f"degree ({degree}) must be within [-1, 12]")
    if mdegree < 0 or mdegree > 12:
        raise ValueError(f"mdegree ({mdegree}) must be within [0, 12]")
    if abs(v_init) > 2500.0 or abs(gv_init) > 2500.0:
        raise ValueError("Initial velocity guess must be within [-2500, 2500] km/s")
    if sig_init < 20.0 or sig_init > 800.0:
        raise ValueError(f"start_sigma_kms ({sig_init}) must be within [20, 800] km/s")
    if gs_init < 10.0 or gs_init > 600.0:
        raise ValueError(f"start_gas_sigma_kms ({gs_init}) must be within [10, 600] km/s")
    if snr_synth < 5.0 or snr_synth > 500.0:
        raise ValueError(f"snr_synthetic ({snr_synth}) must be within [5, 500]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")
    if seed < 0:
        raise ValueError(f"seed ({seed}) must be >= 0")

    c_kms = 299_792.458

    def _build_ssp_templates(wave_arr):
        x = wave_arr / 5000.0
        t_young = x ** (-0.9)
        t_inter = x ** 0.1
        t_old = x ** 0.75
        features = [
            (3933.66, 3.2, 0.12, 0.35, 0.55),
            (3968.47, 3.2, 0.16, 0.36, 0.50),
            (4101.74, 4.5, 0.38, 0.18, 0.06),
            (4304.40, 4.0, 0.05, 0.22, 0.38),
            (4340.47, 4.5, 0.36, 0.16, 0.05),
            (4861.33, 4.8, 0.35, 0.18, 0.07),
            (5175.40, 3.8, 0.04, 0.20, 0.38),
            (5270.00, 3.5, 0.03, 0.14, 0.26),
            (5335.00, 3.5, 0.03, 0.12, 0.22),
            (5892.50, 3.5, 0.04, 0.16, 0.32),
        ]
        for lam0, sig_a, d_y, d_i, d_o in features:
            prof = np.exp(-0.5 * ((wave_arr - lam0) / sig_a) ** 2)
            t_young = t_young * (1.0 - d_y * prof)
            t_inter = t_inter * (1.0 - d_i * prof)
            t_old = t_old * (1.0 - d_o * prof)
        return np.column_stack([t_young, t_inter, t_old])

    def _default_flux_err(f_arr):
        fin_f = f_arr[np.isfinite(f_arr)]
        pos_f = fin_f[fin_f > 0.0]
        scale = float(np.median(pos_f)) if pos_f.size > 0 else (
            float(np.median(np.abs(fin_f))) if fin_f.size > 0 else 0.0
        )
        floor = max(1.0e-3 * scale, np.finfo(float).tiny) if scale > 0.0 else 1.0e-3
        return np.maximum(0.03 * np.abs(f_arr), floor)

    def _parse_spectrum(raw_bytes, spec_name, spec_suffix):
        if spec_suffix == ".fits":
            from astropy.io import fits

            with fits.open(io.BytesIO(raw_bytes), memmap=False) as hdul:
                hdu = next((h for h in hdul if h.data is not None), None)
                if hdu is None:
                    raise ValueError(f"FITS file {spec_name!r} contains no data")
                data = hdu.data
                if getattr(data, "names", None):
                    cols = {n.lower(): n for n in data.names}
                    w_col = next((cols[k] for k in ("wave", "wavelength", "wavelength_a", "lam", "loglam") if k in cols), None)
                    f_col = next((cols[k] for k in ("flux", "flam", "spec") if k in cols), None)
                    e_col = next((cols[k] for k in ("flux_err", "err", "error", "sigma") if k in cols), None)
                    if w_col is None or f_col is None:
                        raise ValueError("FITS table must contain wavelength and flux columns")
                    w = np.asarray(data[w_col], dtype=float)
                    if w_col.lower() == "loglam":
                        w = 10.0 ** w
                    f = np.asarray(data[f_col], dtype=float)
                    e = np.asarray(data[e_col], dtype=float) if e_col else _default_flux_err(f)
                else:
                    arr = np.asarray(data, dtype=float)
                    if arr.ndim == 2 and arr.shape[1] >= 2:
                        w = arr[:, 0]
                        f = arr[:, 1]
                        e = arr[:, 2] if arr.shape[1] >= 3 else _default_flux_err(f)
                    else:
                        raise ValueError("FITS spectrum must be a 2D array or table with wavelength and flux columns")
                return w, f, e

        raw_lines = raw_bytes.decode("utf-8").splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        waves, fluxes, errs = [], [], []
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
            if not waves and header is None:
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
                    raise ValueError(f"Spectrum row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                w_key = next(
                    (k for k in ("wavelength_a", "wave_a", "lam_a", "wavelength", "wave", "lam") if k in rmap),
                    None,
                )
                f_key = next((k for k in ("flux", "flam", "spec", "intensity") if k in rmap), None)
                e_key = next((k for k in ("flux_err", "err", "error", "sigma") if k in rmap), None)
                if w_key is None or f_key is None:
                    raise ValueError("Spectrum header must contain wavelength and flux columns")
                try:
                    wv = float(rmap[w_key])
                    fv = float(rmap[f_key])
                    ev = float(rmap[e_key]) if e_key is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            else:
                try:
                    wv = float(parts[0])
                    fv = float(parts[1])
                    ev = float(parts[2]) if len(parts) >= 3 else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric value on row {line_no}: {line!r}") from exc
            waves.append(wv)
            fluxes.append(fv)
            errs.append(ev)
        w_arr = np.asarray(waves, dtype=float)
        f_arr = np.asarray(fluxes, dtype=float)
        if any(ev is None for ev in errs):
            fallback_e = _default_flux_err(f_arr)
            e_arr = np.array(
                [fallback_e[i] if ev is None else ev for i, ev in enumerate(errs)],
                dtype=float,
            )
        else:
            e_arr = np.asarray(errs, dtype=float)
        return w_arr, f_arr, e_arr

    spec_raw = inputs_map.get("spectrum")
    if spec_raw is not None and str(spec_raw).strip():
        spec_name, spec_suffix, spec_bytes = _read_confined_bytes(
            spec_raw,
            {".csv", ".tsv", ".dat", ".txt", ".fits"},
            32_000_000,
            "1D spectrum",
        )
        wave_in, flux_in, err_in = _parse_spectrum(spec_bytes, spec_name, spec_suffix)
        input_source = spec_name
    else:
        rng = np.random.default_rng(seed)
        wave_in = np.linspace(3700.0, 6800.0, 1200)
        ssp = _build_ssp_templates(wave_in)
        cont = 0.25 * ssp[:, 0] + 0.55 * ssp[:, 1] + 0.20 * ssp[:, 2]
        v_true = 115.0
        sig_true = 155.0
        dv_pix = (wave_in[1] - wave_in[0]) / np.median(wave_in) * c_kms
        v_shift_pix = v_true / dv_pix
        sig_pix = sig_true / dv_pix
        k_half = max(12, int(math.ceil(4.0 * sig_pix)))
        kx = np.arange(-k_half, k_half + 1, dtype=float)
        ker = np.exp(-0.5 * ((kx - v_shift_pix) / max(sig_pix, 0.5)) ** 2)
        ker /= np.sum(ker)
        conv = np.convolve(cont, ker, mode="same")
        if fit_gas:
            gas_lines = (
                (3727.4, 0.22, 115.0, 95.0),
                (4861.3, 0.14, 115.0, 95.0),
                (5006.8, 0.28, 115.0, 95.0),
                (6562.8, 0.36, 115.0, 95.0),
                (6583.5, 0.18, 115.0, 95.0),
            )
            for lam0, amp, gv, gs in gas_lines:
                lam_c = lam0 * (1.0 + gv / c_kms)
                sig_a = lam0 * (gs / c_kms)
                conv = conv + amp * np.exp(-0.5 * ((wave_in - lam_c) / sig_a) ** 2)
        err_in = np.full_like(wave_in, float(np.median(conv)) / snr_synth)
        flux_in = conv + rng.normal(0.0, err_in)
        input_source = "synthetic_galaxy"

    if len(wave_in) < 32:
        raise ValueError(f"Spectrum must have at least 32 pixels (got {len(wave_in)})")
    if len(wave_in) > 32768:
        raise ValueError(f"Spectrum length {len(wave_in)} exceeds maximum 32768 pixels")
    if not (np.all(np.isfinite(wave_in)) and np.all(np.isfinite(flux_in)) and np.all(np.isfinite(err_in))):
        raise ValueError("Spectrum contains non-finite values")
    if np.any(wave_in <= 0.0) or np.any(np.diff(wave_in) <= 0.0):
        raise ValueError("Spectrum wavelengths must be strictly positive and strictly increasing")
    if np.any(err_in <= 0.0):
        raise ValueError("Spectrum flux errors must be strictly positive")

    pos = flux_in[flux_in > 0.0]
    flux_scale = float(np.median(pos)) if pos.size > 0 else float(np.median(np.abs(flux_in)))
    if not math.isfinite(flux_scale) or flux_scale <= 0.0:
        raise ValueError("Spectrum flux scale must be finite and positive")

    log(f"ppxf {ppxf_version}: fitting {len(wave_in)} pixels ({input_source}), velscale={velscale_kms:.1f} km/s")

    expected_dln = velscale_kms / c_kms
    dln_in = np.diff(np.log(wave_in))
    if np.all(np.abs(dln_in - expected_dln) / expected_dln <= 1.0e-4):
        wave = wave_in.copy()
        ln_lam = np.log(wave)
        galaxy_phys = flux_in.copy()
        noise_phys = err_in.copy()
        velscale = float(velscale_kms)
    else:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            galaxy_phys, ln_lam, velscale = ppxf_util.log_rebin(wave_in, flux_in, velscale=velscale_kms)
            var_rebin, _, _ = ppxf_util.log_rebin(wave_in, err_in * err_in, velscale=velscale_kms)
        in_dw = np.gradient(wave_in)
        wave = np.exp(ln_lam)
        out_dw = np.gradient(wave)
        in_dw_at_out = np.interp(wave, wave_in, in_dw)
        n_pix_eff = np.maximum(out_dw / np.maximum(in_dw_at_out, 1.0e-30), 1.0e-12)
        noise_phys = np.sqrt(np.maximum(var_rebin / n_pix_eff, np.finfo(float).tiny))
        velscale = float(velscale)

    galaxy = galaxy_phys / flux_scale
    noise = np.maximum(noise_phys / flux_scale, np.finfo(float).tiny)

    dln = velscale / c_kms
    v_pad = max(abs(v_init), abs(gv_init)) + 3200.0
    pad_pix = max(64, int(math.ceil(v_pad / max(velscale, 1.0))))
    ln_lam_temp = np.concatenate([
        ln_lam[0] - dln * np.arange(pad_pix, 0, -1),
        ln_lam,
        ln_lam[-1] + dln * np.arange(1, pad_pix + 1),
    ])
    wave_temp = np.exp(ln_lam_temp)

    stars_templates = _build_ssp_templates(wave_temp)
    n_stars = stars_templates.shape[1]
    star_norms = np.array([
        float(np.median(stars_templates[:, j])) if np.median(stars_templates[:, j]) > 0.0 else 1.0
        for j in range(n_stars)
    ])
    stars_templates = stars_templates / star_norms[None, :]

    stellar_meta = [
        {"id": "ssp_young", "label": "Young SSP (0.5 Gyr, [M/H]=-0.2)"},
        {"id": "ssp_inter", "label": "Intermediate SSP (3.0 Gyr, [M/H]=0.0)"},
        {"id": "ssp_old", "label": "Old Metal-Rich SSP (12.0 Gyr, [M/H]=+0.2)"},
    ]

    start_stars = [v_init, sig_init] + [0.0] * max(0, moments - 2)
    gas_names = []
    line_waves = np.array([], dtype=float)
    has_gas = False

    if fit_gas:
        def _fwhm_gal(lam_arr):
            return np.asarray(lam_arr, dtype=float) * (1.5 * velscale / c_kms)

        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            gas_templates, gas_names_arr, line_wave_arr = ppxf_util.emission_lines(
                ln_lam_temp, [float(wave[0]), float(wave[-1])], _fwhm_gal
            )
        if gas_templates.size > 0 and gas_templates.ndim == 2 and gas_templates.shape[1] > 0:
            has_gas = True
            gas_names = [str(g) for g in gas_names_arr]
            line_waves = np.asarray(line_wave_arr, dtype=float)
            templates = np.column_stack([stars_templates, gas_templates])
            n_gas = gas_templates.shape[1]
            gas_component = np.array([False] * n_stars + [True] * n_gas, dtype=bool)
            if tie_gas:
                component = [0] * (n_stars + n_gas)
                mom_arg = moments
                start_arg = start_stars
            else:
                component = [0] * n_stars + [1] * n_gas
                mom_arg = [moments, 2]
                start_arg = [start_stars, [gv_init, gs_init]]
        else:
            templates = stars_templates
            gas_component = None
            component = 0
            mom_arg = moments
            start_arg = start_stars
    else:
        templates = stars_templates
        gas_component = None
        component = 0
        mom_arg = moments
        start_arg = start_stars

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        pp = PpxfSolver(
            templates,
            galaxy,
            noise,
            velscale,
            start_arg,
            degree=degree,
            mdegree=mdegree,
            moments=mom_arg,
            component=component,
            gas_component=gas_component,
            gas_names=gas_names if has_gas else None,
            lam=wave,
            lam_temp=wave_temp,
            quiet=True,
        )

    chi2_red = fin(pp.chi2) or 1.0
    err_scale = math.sqrt(max(chi2_red, 1.0))

    if has_gas and not tie_gas:
        sol_star = np.asarray(pp.sol[0], dtype=float)
        err_star = np.asarray(pp.error[0], dtype=float) * err_scale
        sol_gas = np.asarray(pp.sol[1], dtype=float)
        err_gas = np.asarray(pp.error[1], dtype=float) * err_scale
        gas_tied = False
    else:
        sol_star = np.asarray(pp.sol, dtype=float)
        err_star = np.asarray(pp.error, dtype=float) * err_scale
        sol_gas = sol_star[:2]
        err_gas = err_star[:2]
        gas_tied = True

    v_fit = fin(sol_star[0]) if fin(sol_star[0]) is not None else v_init
    sig_fit = fin(sol_star[1]) if fin(sol_star[1]) is not None else sig_init
    h3_fit = (fin(sol_star[2]) or 0.0) if len(sol_star) > 2 else 0.0
    h4_fit = (fin(sol_star[3]) or 0.0) if len(sol_star) > 3 else 0.0

    v_err = fin(err_star[0]) or 0.0
    sig_err = fin(err_star[1]) or 0.0
    h3_err = (fin(err_star[2]) or 0.0) if len(err_star) > 2 else 0.0
    h4_err = (fin(err_star[3]) or 0.0) if len(err_star) > 3 else 0.0

    gv_fit = fin(sol_gas[0]) if fin(sol_gas[0]) is not None else gv_init
    gs_fit = fin(sol_gas[1]) if fin(sol_gas[1]) is not None else gs_init
    gv_err = fin(err_gas[0]) or 0.0
    gs_err = fin(err_gas[1]) or 0.0

    bestfit_norm = np.asarray(pp.bestfit, dtype=float)
    gas_norm = (
        np.asarray(pp.gas_bestfit, dtype=float)
        if has_gas and getattr(pp, "gas_bestfit", None) is not None
        else np.zeros_like(bestfit_norm)
    )
    stellar_norm = bestfit_norm - gas_norm
    resid_norm = galaxy - bestfit_norm

    bestfit_phys = bestfit_norm * flux_scale
    gas_phys = gas_norm * flux_scale
    resid_phys = resid_norm * flux_scale

    total_chi2 = fin(np.sum((resid_norm / noise) ** 2)) or 0.0
    n_pix = len(wave)
    n_nonlin = moments + (2 if (has_gas and not tie_gas) else 0) + mdegree
    n_lin = templates.shape[1] + (degree + 1 if degree >= 0 else 0)
    dof = max(1, n_pix - n_nonlin - n_lin)
    reduced_chi2 = fin(total_chi2 / dof) or 0.0
    rms_residual = fin(np.sqrt(np.mean(resid_phys * resid_phys))) or 0.0

    emission_lines = []
    if has_gas:
        gas_flux_arr = np.asarray(getattr(pp, "gas_flux", np.zeros(len(gas_names))), dtype=float)
        gas_err_arr = np.asarray(getattr(pp, "gas_flux_error", np.zeros(len(gas_names))), dtype=float) * err_scale
        for idx, name in enumerate(gas_names):
            lam0 = fin(line_waves[idx]) if idx < len(line_waves) else 5000.0
            integ_norm = fin(gas_flux_arr[idx]) if idx < len(gas_flux_arr) else 0.0
            integ_err_norm = fin(gas_err_arr[idx]) if idx < len(gas_err_arr) else 0.0
            lam_obs = lam0 * math.exp(gv_fit / c_kms)
            nearest_idx = int(np.argmin(np.abs(wave - lam_obs)))
            dlam = float(wave[nearest_idx]) * velscale / c_kms
            local_cont = max(abs(fin(stellar_norm[nearest_idx]) or 1.0), 1.0e-6)
            integ_phys = (integ_norm or 0.0) * flux_scale * dlam
            integ_err_phys = (integ_err_norm or 0.0) * flux_scale * dlam
            snr_line = (
                round(integ_phys / integ_err_phys, 3)
                if integ_err_phys > np.finfo(float).tiny
                else None
            )
            ew_a = ((integ_norm or 0.0) * dlam) / local_cont
            emission_lines.append({
                "name": name,
                "rest_wavelength_a": round(lam0, 3),
                "integrated_flux": fin(integ_phys),
                "flux_err": fin(integ_err_phys),
                "snr": snr_line,
                "equivalent_width_a": round(ew_a, 4),
            })

    star_w_raw = np.asarray(pp.weights[:n_stars], dtype=float)
    w_sum = max(fin(np.sum(star_w_raw)) or 1.0, 1.0e-12)
    template_weights = [
        {
            "id": stellar_meta[idx]["id"],
            "label": stellar_meta[idx]["label"],
            "light_fraction": round((fin(star_w_raw[idx]) or 0.0) / w_sum, 6),
        }
        for idx in range(n_stars)
    ]

    spectrum_table = [
        {
            "wavelength_a": round(float(wave[i]), 4),
            "data_flux": fin(galaxy_phys[i]),
            "best_fit": fin(bestfit_phys[i]),
            "gas_component": fin(gas_phys[i]),
            "residual": fin(resid_phys[i]),
        }
        for i in range(0, n_pix, max(1, n_pix // 240))
    ]

    if _plot_data is not None:
        _plot_data["wave"] = wave.tolist()
        _plot_data["flux"] = galaxy_phys.tolist()
        _plot_data["best_fit"] = bestfit_phys.tolist()
        _plot_data["gas"] = gas_phys.tolist()
        _plot_data["residual"] = resid_phys.tolist()
        _plot_data["stellar"] = {"v": v_fit, "sigma": sig_fit, "h3": h3_fit, "h4": h4_fit}

    return {
        "ppxf_version": ppxf_version,
        "input_source": input_source,
        "n_pixels": n_pix,
        "velscale_kms": round(velscale, 4),
        "moments": moments,
        "degree": degree,
        "mdegree": mdegree,
        "fit_gas": fit_gas and has_gas,
        "stellar_v_kms": round(v_fit, 4),
        "stellar_v_err_kms": round(v_err, 4),
        "stellar_sigma_kms": round(sig_fit, 4),
        "stellar_sigma_err_kms": round(sig_err, 4),
        "stellar_h3": round(h3_fit, 5),
        "stellar_h3_err": round(h3_err, 5),
        "stellar_h4": round(h4_fit, 5),
        "stellar_h4_err": round(h4_err, 5),
        "gas_v_kms": round(gv_fit, 4),
        "gas_v_err_kms": round(gv_err, 4),
        "gas_sigma_kms": round(gs_fit, 4),
        "gas_sigma_err_kms": round(gs_err, 4),
        "gas_tied_to_stars": gas_tied,
        "chi2": round(total_chi2, 4),
        "dof": dof,
        "reduced_chi2": round(reduced_chi2, 5),
        "rms_residual": fin(rms_residual),
        "emission_lines": emission_lines,
        "template_weights": template_weights,
        "spectrum_sample": spectrum_table,
    }


def _figure(res, png_path, plot_data=None):
    """Plot observed spectrum, pPXF best fit, gas component, and residuals."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else {}
    if "wave" in src:
        w = np.asarray(src["wave"], dtype=float)
        f = np.asarray(src["flux"], dtype=float)
        bf = np.asarray(src["best_fit"], dtype=float)
        gas = np.asarray(src["gas"], dtype=float)
        resid = np.asarray(src["residual"], dtype=float)
    else:
        samp = res.get("spectrum_sample") or []
        w = np.array([r["wavelength_a"] for r in samp], dtype=float)
        f = np.array([r["data_flux"] for r in samp], dtype=float)
        bf = np.array([r["best_fit"] for r in samp], dtype=float)
        gas = np.array([r["gas_component"] for r in samp], dtype=float)
        resid = np.array([r["residual"] for r in samp], dtype=float)

    fig, (ax0, ax1) = plt.subplots(
        2, 1, figsize=(9.6, 5.2), dpi=120, sharex=True, gridspec_kw={"height_ratios": [3, 1]}
    )
    if w.size:
        ax0.plot(w, f, color="#334155", lw=0.9, label="Spectrum")
        ax0.plot(w, bf, color="#dc2626", lw=1.2, label="pPXF Best Fit")
        if np.any(np.abs(gas) > 0.0):
            ax0.plot(w, gas, color="#2563eb", lw=1.0, alpha=0.8, label="Gas Emission")
        ax1.plot(w, resid, color="#0f766e", lw=0.8)
        ax1.axhline(0.0, color="#64748b", ls="--", lw=0.8)

    ax0.set_ylabel("Flux")
    ax0.set_title(
        f"pPXF Fit (V={res['stellar_v_kms']:.1f} km/s, sigma={res['stellar_sigma_kms']:.1f} km/s, chi2/dof={res['reduced_chi2']:.2f})"
    )
    ax0.legend(frameon=False, fontsize=8)
    ax1.set_xlabel(r"Rest Wavelength ($\mathrm{\AA}$)")
    ax1.set_ylabel("Residual")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def fit(ctx, inputs, options):
    ctx.progress(None, "running pPXF full-spectrum stellar kinematics & gas fit")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("full-spectrum kinematics fitting", "ppxf", res["ppxf_version"], module="ppxf")
    ctx.progress(0.7, "writing results")

    kin_cols = [
        {"id": "parameter", "label": "Parameter"},
        {"id": "value", "label": "Value"},
        {"id": "uncertainty", "label": "1-sigma Error"},
        {"id": "unit", "label": "Unit"},
    ]
    kin_rows = [
        ["Stellar Velocity V", res["stellar_v_kms"], res["stellar_v_err_kms"], "km/s"],
        ["Stellar Dispersion sigma", res["stellar_sigma_kms"], res["stellar_sigma_err_kms"], "km/s"],
        ["Gauss-Hermite h3", res["stellar_h3"], res["stellar_h3_err"], ""],
        ["Gauss-Hermite h4", res["stellar_h4"], res["stellar_h4_err"], ""],
        ["Gas Velocity V_gas", res["gas_v_kms"], res["gas_v_err_kms"], "km/s"],
        ["Gas Dispersion sigma_gas", res["gas_sigma_kms"], res["gas_sigma_err_kms"], "km/s"],
        ["Reduced chi2", res["reduced_chi2"], None, ""],
    ]
    rel = ctx.write_json("kinematics.json", _table(kin_cols, kin_rows))
    ctx.artifact("table", rel, "pPXF stellar & gas kinematics")

    em_cols = [
        {"id": "name", "label": "Line"},
        {"id": "rest_wavelength_a", "label": "$\\lambda_0$", "unit": "A"},
        {"id": "integrated_flux", "label": "Integrated Flux"},
        {"id": "flux_err", "label": "Flux Error"},
        {"id": "snr", "label": "S/N"},
        {"id": "equivalent_width_a", "label": "EW", "unit": "A"},
    ]
    rel = ctx.write_json(
        "emission_lines.json",
        _table(em_cols, [[r[c["id"]] for c in em_cols] for r in res["emission_lines"]]),
    )
    ctx.artifact("table", rel, "pPXF nebular emission line measurements")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting pPXF full-spectrum fit")
        try:
            _figure(res, ctx.out_dir / "fit.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/fit.png", "pPXF full-spectrum fit")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "ppxf_version": res["ppxf_version"],
        "stellar_v_kms": res["stellar_v_kms"],
        "stellar_sigma_kms": res["stellar_sigma_kms"],
        "reduced_chi2": res["reduced_chi2"],
        "n_emission_lines": len(res["emission_lines"]),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with ppxf directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight pPXF lab run with ppxf directly.\n\n'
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
        "    print('V =', res['stellar_v_kms'], 'sigma =', res['stellar_sigma_kms'])\n"
    )
