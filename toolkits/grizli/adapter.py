"""Grizli lab adapter: strict preflight and *.beams.fits redshift/line fitting via grizli.

`compute` uses only Python stdlib (plus static `import grizli` when installed) and
embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream grizli.multifit.MultiBeam on a *.beams.fits file, or fail honestly."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    import stat
    from pathlib import Path

    install_msg = (
        "needs grizli, not installed. Official install: `pip install grizli astropy eazy` "
        "(or `mamba install -c conda-forge grizli`); upstream grizli fits real multi-PA "
        "*.beams.fits files via grizli.multifit.MultiBeam and requires GRIZLI calibration files. "
        "Docs: https://grizli.readthedocs.io/"
    )

    z_min = float(opt.get("z_min", 0.4))
    z_max = float(opt.get("z_max", 3.6))
    fcontam = float(opt.get("fcontam", 0.2))
    min_sens = float(opt.get("min_sens", 0.05))
    fitter = str(opt.get("fitter", "nnls")).strip().lower()

    for pname, val in (
        ("z_min", z_min),
        ("z_max", z_max),
        ("fcontam", fcontam),
        ("min_sens", min_sens),
    ):
        if not math.isfinite(val):
            raise ValueError(f"grizli parameter {pname!r} must be finite")

    if not (0.0 <= z_min <= 14.5):
        raise ValueError("z_min must be in [0, 14.5]")
    if not (0.1 <= z_max <= 15.0) or z_max <= z_min + 0.05:
        raise ValueError("z_max must be in [0.1, 15] and at least z_min + 0.05")
    if not (0.0 <= fcontam <= 5.0):
        raise ValueError("fcontam must be in [0, 5]")
    if not (0.0 <= min_sens <= 1.0):
        raise ValueError("min_sens must be in [0, 1]")
    if fitter not in ("nnls", "lstsq"):
        raise ValueError(f"Unsupported fitter {fitter!r}; expected 'nnls' or 'lstsq'")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import grizli
            from grizli import multifit, utils
    except ImportError as exc:
        raise RuntimeError(install_msg) from exc

    try:
        grizli_version = meta.version("grizli")
    except Exception:
        grizli_version = str(getattr(grizli, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"beams_fits": str(inputs)}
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

    def _confine_and_stat(raw_path, max_bytes, label):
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
        if not (low_name.endswith(".beams.fits") or low_name.endswith(".beams.fits.gz")):
            raise ValueError(f"{label} {p.name!r} must be a *.beams.fits or *.beams.fits.gz file")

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
        finally:
            os.close(fd)
        return open_target

    beams_raw = inputs_map.get("beams_fits")
    if beams_raw is None or not str(beams_raw).strip():
        raise ValueError(
            "grizli requires an uploaded *.beams.fits file (no synthetic grism fallback; "
            "supply a *.beams.fits file or use the built-in grizli forward model)"
        )
    beams_path = _confine_and_stat(beams_raw, 256_000_000, "Grizli beams file")

    log(f"Running grizli {grizli_version} MultiBeam on {beams_path.name}")
    mb = multifit.MultiBeam(str(beams_path), fcontam=fcontam, psf=True, min_sens=min_sens)
    t0 = utils.load_templates(fwhm=1200, line_complexes=True, stars=False, full_line_list=None, alf_template=False)
    t1 = utils.load_templates(fwhm=1200, line_complexes=False, stars=False, full_line_list=None, alf_template=False)
    fit, _fig = mb.fit_redshift(
        zr=[z_min, z_max],
        dz=[0.004, 0.0005],
        prior=None,
        fitter=fitter,
        templates=t0,
        make_figure=False,
    )

    zgrid = [fin(z) for z in fit.get("zgrid", [])]
    chi2 = [fin(c) for c in fit.get("chi2", [])]
    valid_chi2 = [c for c in chi2 if c is not None]
    if not valid_chi2:
        raise RuntimeError("grizli fit_redshift returned an empty or non-finite chi2 grid")
    chi2_min = min(valid_chi2)
    zbest = fin(fit.get("zbest"))
    if zbest is None and len(zgrid) == len(chi2):
        idx = next((i for i, c in enumerate(chi2) if c == chi2_min), None)
        if idx is not None:
            zbest = zgrid[idx]
    if zbest is None:
        raise RuntimeError("grizli fit_redshift did not return a finite zbest")

    tfit = mb.template_at_z(z=zbest, templates=t1, fitter=fitter)
    cfit = tfit.get("cfit", {}) if isinstance(tfit, dict) else {}
    line_fluxes = []
    for line_id, keys in (
        ("Halpha", ("line Ha", "Ha", "line Halpha")),
        ("OIII_5007", ("line OIII", "OIII", "line OIII-5007")),
        ("OII_3727", ("line OII", "OII", "line OII-3727")),
    ):
        found = False
        flux_val = None
        err_val = None
        for key in keys:
            if key in cfit:
                raw_v = cfit[key]
                if isinstance(raw_v, (list, tuple)) and len(raw_v) >= 2:
                    flux_val = fin(raw_v[0])
                    err_raw = fin(raw_v[1])
                    err_val = abs(err_raw) if err_raw is not None else None
                else:
                    flux_val = fin(raw_v)
                found = True
                break
        if not found or flux_val is None:
            line_fluxes.append(
                {
                    "line_id": line_id,
                    "in_bandpass": False,
                    "flux_1e17": None,
                    "flux_err_1e17": None,
                    "snr": None,
                }
            )
            continue
        f_scaled = fin(flux_val * 1.0e17)
        e_scaled = fin(err_val * 1.0e17) if err_val is not None else None
        snr = fin(f_scaled / e_scaled) if (f_scaled is not None and e_scaled is not None and e_scaled > 0.0) else None
        line_fluxes.append(
            {
                "line_id": line_id,
                "in_bandpass": True,
                "flux_1e17": f_scaled,
                "flux_err_1e17": e_scaled,
                "snr": snr,
            }
        )

    if _plot_data is not None:
        _plot_data["zgrid"] = [z for z, c in zip(zgrid, chi2) if z is not None and c is not None]
        _plot_data["chi2"] = [c for z, c in zip(zgrid, chi2) if z is not None and c is not None]

    return {
        "toolkit": "grizli",
        "grizli_version": grizli_version,
        "beams_file": beams_path.name,
        "n_beams": int(getattr(mb, "N", len(getattr(mb, "beams", [])))),
        "zbest": fin(round(zbest, 5)),
        "z_risk": fin(fit.get("z_risk")),
        "chi2_min": fin(round(chi2_min, 4)),
        "line_fluxes": line_fluxes,
    }


def _figure(res, png_path, plot_data=None):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else {}
    fig, ax = plt.subplots(figsize=(6.8, 3.8), dpi=120)
    zgrid = src.get("zgrid", [])
    chi2 = src.get("chi2", [])
    if zgrid and chi2:
        ax.plot(zgrid, chi2, color="#1d4ed8", lw=1.8)
    ax.set_xlabel("Redshift z")
    ax.set_ylabel("chi2(z)")
    ax.set_title(f"grizli MultiBeam ({res['beams_file']}, zbest={res['zbest']})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_grizli(ctx, inputs, options):
    ctx.progress(None, "checking and running grizli MultiBeam")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("slitless grism fitting", "grizli", res["grizli_version"], module="grizli")
    ctx.progress(0.75, "writing results")

    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["grizli version", res["grizli_version"]],
        ["Beams file", res["beams_file"]],
        ["Beams count", res["n_beams"]],
        ["zbest", res["zbest"]],
        ["chi2_min", res["chi2_min"]],
    ]
    if res["z_risk"] is not None:
        rows.insert(4, ["z_risk", res["z_risk"]])
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "grizli redshift fit summary")

    lcols = [
        {"id": "line_id", "label": "Line"},
        {"id": "flux_1e17", "label": "Flux (1e-17 cgs)"},
        {"id": "flux_err_1e17", "label": "Err (1e-17 cgs)"},
        {"id": "snr", "label": "S/N"},
    ]
    rel = ctx.write_json(
        "line_fluxes.json",
        _table(lcols, [[r[c["id"]] for c in lcols] for r in res["line_fluxes"]]),
    )
    ctx.artifact("table", rel, "grizli emission-line fluxes")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.9, "plotting chi2(z)")
        try:
            _figure(res, ctx.out_dir / "grizli.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/grizli.png", "grizli chi2(z) fit")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "grizli_version": res["grizli_version"],
        "beams_file": res["beams_file"],
        "zbest": res["zbest"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with grizli directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight grizli lab run directly.\n\n'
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
        "    print('grizli ok: zbest =', res['zbest'])\n"
    )
