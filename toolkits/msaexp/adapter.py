"""msaexp lab adapter: strict preflight and JWST NIRSpec MSA 1D redshift fitting via msaexp.

`compute` uses only Python stdlib (plus static `import msaexp` and optional `astropy`
when installed) and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream msaexp.spectrum.fit_redshift on a SPEC1D FITS or ASCII spectrum."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    import stat
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs msaexp, not installed. Official install: `pip install msaexp astropy` "
        "(upstream msaexp.spectrum.fit_redshift fits JWST NIRSpec MSA *.spec.fits SPEC1D "
        "files or uploaded 1D spectra and requires msaexp calibration data). "
        "Docs: https://msaexp.readthedocs.io/"
    )

    grating = str(opt.get("grating", "auto")).strip().lower()
    if grating not in ("auto", "prism", "g140m", "g235m", "g395m"):
        raise ValueError(f"Unsupported grating {grating!r}")
    z_min = float(opt.get("z_min", 0.5))
    z_max = float(opt.get("z_max", 12.0))
    n_spline = int(opt.get("n_spline", 41))
    lsf_scale = float(opt.get("lsf_scale", 1.3))
    vel_disp = float(opt.get("velocity_disp_kms", 100.0))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    for pname, val in (
        ("z_min", z_min),
        ("z_max", z_max),
        ("lsf_scale", lsf_scale),
        ("velocity_disp_kms", vel_disp),
    ):
        if not math.isfinite(val):
            raise ValueError(f"msaexp parameter {pname!r} must be finite")

    if not (0.0 <= z_min <= 14.9):
        raise ValueError("z_min must be in [0, 14.9]")
    if not (0.1 <= z_max <= 15.0) or z_max <= z_min + 0.05:
        raise ValueError("z_max must be in [0.1, 15] and at least z_min + 0.05")
    if not (3 <= n_spline <= 100):
        raise ValueError("n_spline must be in [3, 100]")
    if not (0.5 <= lsf_scale <= 2.5):
        raise ValueError("lsf_scale must be in [0.5, 2.5]")
    if not (10.0 <= vel_disp <= 600.0):
        raise ValueError("velocity_disp_kms must be in [10, 600]")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import msaexp
            import msaexp.spectrum
    except ImportError as exc:
        raise RuntimeError(install_msg) from exc

    try:
        msaexp_version = meta.version("msaexp")
    except Exception:
        msaexp_version = str(getattr(msaexp, "__version__", "installed"))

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

    def _confine_and_stat(raw_path, allowed_exts, max_bytes, label, read_bytes=False):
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
            raise ValueError(f"{label} path {p.name!r} is outside allowed input roots")

        low_name = open_target.name.lower()
        if not any(low_name.endswith(ext) for ext in allowed_exts):
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)}"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(open_target, flags)
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc
        except OSError as exc:
            raise ValueError(f"{label} {p.name!r} could not be opened: {exc}") from exc
        raw_data = None
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
            if read_bytes:
                with os.fdopen(fd, "rb") as fh:
                    fd = -1
                    raw_data = fh.read(max_bytes + 1)
                if len(raw_data) > max_bytes:
                    raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        finally:
            if fd >= 0:
                os.close(fd)
        return open_target, raw_data

    spec_raw = inputs_map.get("spectrum")
    if spec_raw is None or not str(spec_raw).strip():
        raise ValueError(
            "msaexp requires an uploaded JWST NIRSpec 1D spectrum (*.spec.fits or ASCII wave/flux/err table)"
        )

    is_fits = Path(str(spec_raw)).name.lower().endswith((".fits", ".fits.gz"))
    spec_path, raw_bytes = _confine_and_stat(
        spec_raw,
        {".fits", ".fits.gz", ".csv", ".tsv", ".dat", ".txt"},
        64_000_000,
        "NIRSpec 1D spectrum",
        read_bytes=not is_fits,
    )

    grating_map = {
        "prism": ("PRISM", "CLEAR"),
        "g140m": ("G140M", "F100LP"),
        "g235m": ("G235M", "F170LP"),
        "g395m": ("G395M", "F290LP"),
    }

    def _infer_ascii_grating(wave_list):
        ws = sorted(wave_list)
        ratios = [ws[i] / (ws[i + 1] - ws[i]) for i in range(len(ws) - 1) if ws[i + 1] > ws[i]]
        ratios.sort()
        if not ratios or ratios[len(ratios) // 2] < 1000.0:
            return "prism"
        cover = {"g140m": (0.97, 1.89), "g235m": (1.66, 3.17), "g395m": (2.87, 5.27)}
        return max(cover, key=lambda g: sum(1 for x in ws if cover[g][0] <= x <= cover[g][1]))

    if is_fits:
        log(f"Running msaexp {msaexp_version} fit_redshift on FITS {spec_path.name}")
        _fig, sp_obj, data = msaexp.spectrum.fit_redshift(
            str(spec_path),
            z0=[z_min, z_max],
            nspline=n_spline,
            scale_disp=lsf_scale,
            vel_width=vel_disp,
            is_prism=(grating == "prism"),
        )
        detected = getattr(sp_obj, "grating", None) if sp_obj is not None else None
        eff_grating = str(detected).strip().lower() if detected else grating
    else:
        from astropy.io import fits
        from astropy.table import Table
        import astropy.units as u

        text = raw_bytes.decode("utf-8")
        sep = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}[delim_opt]
        waves, fluxes, errs = [], [], []
        saw_two_col_numeric = False
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [c.strip() for c in line.split(",")] if (delim_opt == "auto" and "," in line) else line.split(sep)
            if len(parts) < 2:
                continue
            try:
                w = float(parts[0])
                f = float(parts[1])
            except ValueError:
                continue
            if len(parts) < 3:
                saw_two_col_numeric = True
                continue
            try:
                e = float(parts[2])
            except ValueError:
                continue
            if math.isfinite(w) and w > 0.0 and math.isfinite(f) and math.isfinite(e) and e > 0.0:
                waves.append(w)
                fluxes.append(f)
                errs.append(e)
        if not waves and saw_two_col_numeric:
            raise ValueError(
                f"Spectrum table {spec_path.name!r} must include 3 columns (wave_um, flux_ujy, err_ujy); "
                "missing 1-sigma uncertainty column"
            )
        if len(waves) < 16:
            raise ValueError(f"Spectrum table {spec_path.name!r} needs at least 16 valid (wave, flux, err) rows")
        eff_grating = _infer_ascii_grating(waves) if grating == "auto" else grating
        grating_hdr, filter_hdr = grating_map[eff_grating]
        with tempfile.TemporaryDirectory(prefix="cgs-msaexp-lab-") as tmp:
            tmp_fits = Path(tmp) / "halosight.spec.fits"
            tab = Table()
            tab["wave"] = waves * u.micron
            tab["flux"] = fluxes * u.microJansky
            tab["err"] = errs * u.microJansky
            hdu = fits.BinTableHDU(tab, name="SPEC1D")
            hdu.header["GRATING"] = grating_hdr
            hdu.header["FILTER"] = filter_hdr
            fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(str(tmp_fits), overwrite=True)
            log(f"Running msaexp {msaexp_version} fit_redshift on ASCII {spec_path.name}")
            _fig, _sp, data = msaexp.spectrum.fit_redshift(
                str(tmp_fits),
                z0=[z_min, z_max],
                nspline=n_spline,
                scale_disp=lsf_scale,
                vel_width=vel_disp,
                is_prism=(eff_grating == "prism"),
            )

    z_best = fin(data.get("z"))
    chi2 = fin(data.get("fullchi2"))
    dof = int(data.get("dof", 0) or 0)
    n_par = len(data.get("coeffs") or {})
    wave_out = [fin(w) for w in data.get("wave", [])]
    model_out = [fin(m) for m in data.get("model", [])]

    if _plot_data is not None:
        _plot_data["wave"] = [w for w, m in zip(wave_out, model_out) if w is not None and m is not None]
        _plot_data["model"] = [m for w, m in zip(wave_out, model_out) if w is not None and m is not None]

    return {
        "toolkit": "msaexp",
        "msaexp_version": msaexp_version,
        "input_file": spec_path.name,
        "grating": eff_grating,
        "z_best": fin(round(z_best, 6)) if z_best is not None else None,
        "chi2": fin(round(chi2, 4)) if chi2 is not None else None,
        "dof": dof,
        "n_params": n_par,
    }


def _figure(res, png_path, plot_data=None):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else {}
    fig, ax = plt.subplots(figsize=(7.0, 3.8), dpi=120)
    wave = src.get("wave", [])
    model = src.get("model", [])
    if wave and model:
        ax.plot(wave, model, color="#dc2626", lw=1.6, label="msaexp best fit")
        ax.legend(frameon=False, fontsize=8)
    ax.set_xlabel("Observed wavelength (um)")
    ax.set_ylabel("Flux density (uJy)")
    ax.set_title(f"msaexp ({res['input_file']}, z={res['z_best']})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_msaexp(ctx, inputs, options):
    ctx.progress(None, "checking and running msaexp.spectrum.fit_redshift")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("JWST NIRSpec redshift fitting", "msaexp", res["msaexp_version"], module="msaexp")
    ctx.progress(0.75, "writing results")
    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["msaexp version", res["msaexp_version"]],
        ["Input spectrum", res["input_file"]],
        ["Grating", res["grating"]],
        ["z_best", res["z_best"]],
        ["chi2", res["chi2"]],
        ["DOF", res["dof"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "msaexp redshift fit summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.9, "plotting msaexp best-fit spectrum")
        try:
            _figure(res, ctx.out_dir / "msaexp.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/msaexp.png", "msaexp best-fit spectrum")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "msaexp_version": res["msaexp_version"],
        "input_file": res["input_file"],
        "z_best": res["z_best"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with msaexp directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight msaexp lab run directly.\n\n'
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
        "    print('msaexp ok: z_best =', res['z_best'])\n"
    )
