"""VoigtFit lab adapter: multi-component Voigt profile fitting via VoigtFit.

`compute` is the whole science path and imports only stdlib, numpy, and VoigtFit (plus astropy
for optional FITS inputs). The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(spec_path, opt, log=print):
    """Read a 1D spectrum, configure VoigtFit.DataSet, run lmfit minimization, and collect results."""
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import numpy as np

    try:
        import VoigtFit
        from VoigtFit.container.lines import lineList
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'VoigtFit'. Install the 'cgm' managed environment "
            "(or run: pip install VoigtFit)."
        ) from exc

    try:
        vf_version = meta.version("VoigtFit")
    except Exception:
        vf_version = str(getattr(VoigtFit, "__version__", "installed"))

    z_sys = float(opt["z_sys"])
    res_kms = float(opt["res_kms"])
    n_components = int(opt["n_components"])
    velspan_kms = float(opt["velspan_kms"])
    normalized = bool(opt["normalized"])
    cheb_order = int(opt["cheb_order"])
    initial_b = float(opt["initial_b_kms"])
    initial_log_n = float(opt["initial_log_n"])

    if not math.isfinite(z_sys):
        raise ValueError("z_sys must be finite")
    if res_kms <= 0.0:
        raise ValueError(f"res_kms ({res_kms}) must be > 0")
    if n_components < 1:
        raise ValueError(f"n_components ({n_components}) must be >= 1")
    if velspan_kms <= 0.0:
        raise ValueError(f"velspan_kms ({velspan_kms}) must be > 0")
    if not normalized and cheb_order < 0:
        raise ValueError("cheb_order must be >= 0 when normalized is false (or enable normalized)")

    raw_tags = str(opt.get("line_tags", "")).strip()
    line_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    if not line_tags:
        raise ValueError("line_tags must specify at least one VoigtFit line tag (e.g., 'OVI_1031')")

    p = Path(spec_path)
    if p.suffix.lower() == ".fits":
        try:
            from astropy.io import fits
        except ImportError as exc:
            raise ImportError("astropy is required to read FITS spectra in the 'cgm' environment") from exc
        with fits.open(p) as hdul:
            hdu = next((h for h in hdul if h.data is not None), None)
            if hdu is None:
                raise ValueError("FITS file has no data HDU")
            data = hdu.data
            cols = {c.lower(): c for c in getattr(data, "names", []) or []}
            w_key = next((cols[k] for k in ("wave", "wavelength", "lambda", "loglam") if k in cols), None)
            f_key = next((cols[k] for k in ("flux", "flx") if k in cols), None)
            e_key = next((cols[k] for k in ("error", "err", "flux_err", "ivar") if k in cols), None)
            if not (w_key and f_key):
                raise ValueError("FITS table must contain WAVE/WAVELENGTH and FLUX columns")
            wave = np.asarray(data[w_key], dtype=float)
            if w_key.lower() == "loglam":
                wave = 10.0 ** wave
            flux = np.asarray(data[f_key], dtype=float)
            if e_key:
                err_raw = np.asarray(data[e_key], dtype=float)
                if e_key.lower() == "ivar":
                    error = np.where(err_raw > 0, 1.0 / np.sqrt(err_raw), 0.0)
                else:
                    error = err_raw
            else:
                error = np.full_like(flux, max(1e-3, 0.05 * float(np.nanmedian(np.abs(flux)))))
    else:
        delim_opt = opt.get("delimiter", "auto")
        delim_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = delim_map[delim_opt]
        waves, fluxes, errs = [], [], []
        with open(p, encoding="utf-8") as fh:
            for raw_line in fh:
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if sep is None and "," in line and len(line.split(",")) >= 2:
                    parts = [c.strip() for c in line.split(",") if c.strip()]
                else:
                    parts = line.split(sep)
                if len(parts) < 2:
                    continue
                try:
                    w = float(parts[0])
                    f = float(parts[1])
                    e = float(parts[2]) if len(parts) >= 3 else 0.05 * max(abs(f), 1.0)
                except ValueError:
                    if not waves:
                        continue
                    raise ValueError(f"Non-numeric spectrum row encountered: {line!r}")
                waves.append(w)
                fluxes.append(f)
                errs.append(e)
        wave = np.asarray(waves, dtype=float)
        flux = np.asarray(fluxes, dtype=float)
        error = np.asarray(errs, dtype=float)

    if wave.size < 16:
        raise ValueError(f"Spectrum has only {wave.size} rows; need at least 16 pixels for Voigt fitting")
    if not (np.all(np.isfinite(wave)) and np.all(np.isfinite(flux)) and np.all(np.isfinite(error))):
        raise ValueError("Spectrum contains NaN or non-finite values")
    if np.any(np.diff(wave) <= 0.0):
        raise ValueError("Spectrum wavelength array must be strictly increasing")
    if np.any(error <= 0.0):
        raise ValueError("Spectrum 1-sigma error array must be strictly positive (> 0)")

    log(f"VoigtFit {vf_version}: loaded {wave.size} pixels covering [{wave[0]:.2f}, {wave[-1]:.2f}] A")
    ds = VoigtFit.DataSet(z_sys)
    ds.verbose = False
    ds.cheb_order = -1 if normalized else cheb_order
    ds.add_data(wave, flux, res_kms, err=error, normalized=normalized)

    known_trans = set(str(t) for t in lineList["trans"])
    ions = []
    for tag in line_tags:
        if tag not in known_trans:
            raise ValueError(
                f"Unknown VoigtFit line tag {tag!r}; expected e.g. 'OVI_1031', 'HI_1215', 'MgII_2796'"
            )
        added = ds.add_line(tag, velspan=velspan_kms)
        if added is False or tag not in ds.lines:
            raise ValueError(
                f"Line {tag!r} at z_sys={z_sys} falls outside spectrum coverage [{wave[0]:.2f}, {wave[-1]:.2f}] A"
            )
        ion = str(ds.lines[tag].ion)
        if ion not in ions:
            ions.append(ion)

    c_kms = 299792.458
    for ion in ions:
        # Place initial velocity guesses near the deepest absorption trough in the ion's primary transition
        primary_tag = next(t for t in line_tags if str(ds.lines[t].ion) == ion)
        lam0 = float(ds.lines[primary_tag].l0)
        vel_grid = c_kms * (wave / (lam0 * (1.0 + z_sys)) - 1.0)
        in_win = np.abs(vel_grid) <= 0.8 * velspan_kms
        if np.any(in_win):
            v_win = vel_grid[in_win]
            f_win = flux[in_win]
            med = float(np.median(f_win))
            f_rel = f_win / med if med > 0.0 else f_win
            v_deep = float(v_win[int(np.argmin(f_rel))])
        else:
            v_deep = 0.0

        if n_components == 1:
            v_inits = [v_deep]
        else:
            half_spread = min(0.25 * velspan_kms, 25.0 * (n_components - 1))
            v_inits = [
                float(np.clip(v_deep + off, -0.8 * velspan_kms, 0.8 * velspan_kms))
                for off in np.linspace(-half_spread, half_spread, n_components)
            ]

        for v_init in v_inits:
            ds.add_component_velocity(ion, v_init, initial_b, initial_log_n)

    ds.prepare_dataset(norm=False, mask=False, verbose=False, check_lines=False)
    if not ds.ready2fit:
        raise RuntimeError("VoigtFit DataSet.prepare_dataset failed for the supplied spectrum and lines")

    popt, chi2 = ds.fit(verbose=False)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    components_out = []
    for ion in ions:
        comps = ds.components.get(ion, [])
        for idx, _comp in enumerate(comps):
            pz = ds.best_fit.get(f"z{idx}_{ion}")
            pb = ds.best_fit.get(f"b{idx}_{ion}")
            pn = ds.best_fit.get(f"logN{idx}_{ion}")
            z_val = fin(getattr(pz, "value", None))
            z_err = fin(getattr(pz, "stderr", None))
            v_val = c_kms * (z_val - z_sys) / (1.0 + z_sys) if z_val is not None else None
            v_err = c_kms * z_err / (1.0 + z_sys) if z_err is not None else None
            components_out.append({
                "ion": ion,
                "component_index": idx + 1,
                "z": z_val,
                "z_err": z_err,
                "v_kms": fin(v_val),
                "v_err_kms": fin(v_err),
                "b_kms": fin(getattr(pb, "value", None)),
                "b_err_kms": fin(getattr(pb, "stderr", None)),
                "log_n": fin(getattr(pn, "value", None)),
                "log_n_err": fin(getattr(pn, "stderr", None)),
            })

    np.random.seed(42)
    tot_n, tot_err = ds.sum_components(ions, rejection=False)
    totals_out = []
    for ion in ions:
        totals_out.append({
            "ion": ion,
            "n_components": len(ds.components.get(ion, [])),
            "log_n_total": fin(tot_n.get(ion)),
            "log_n_total_err": fin(tot_err.get(ion)),
        })

    return {
        "voigtfit_version": vf_version,
        "z_sys": z_sys,
        "res_kms": res_kms,
        "velspan_kms": velspan_kms,
        "normalized": normalized,
        "cheb_order": int(ds.cheb_order),
        "line_tags": line_tags,
        "ions": ions,
        "n_pixels": int(wave.size),
        "chi2": fin(chi2),
        "chi2_red": fin(getattr(popt, "redchi", None)),
        "dof": int(getattr(popt, "nfree", 0)),
        "ndata": int(getattr(popt, "ndata", 0)),
        "nvarys": int(getattr(popt, "nvarys", 0)),
        "components": components_out,
        "totals": totals_out,
    }


def _figure(spec_path, opt, png_path):
    """Plot fitted VoigtFit regions and model profiles."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    import VoigtFit
    from VoigtFit.funcs.voigt import evaluate_continuum

    z_sys = float(opt["z_sys"])
    res_kms = float(opt["res_kms"])
    n_components = int(opt["n_components"])
    velspan_kms = float(opt["velspan_kms"])
    normalized = bool(opt["normalized"])
    cheb_order = int(opt["cheb_order"])
    initial_b = float(opt["initial_b_kms"])
    initial_log_n = float(opt["initial_log_n"])
    line_tags = [t.strip() for t in str(opt["line_tags"]).split(",") if t.strip()]

    waves, fluxes, errs = [], [], []
    with open(spec_path, encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [c.strip() for c in line.split(",")] if "," in line else line.split()
            if len(parts) < 2:
                continue
            try:
                w = float(parts[0])
                f = float(parts[1])
                e = float(parts[2]) if len(parts) >= 3 else 0.05 * max(abs(f), 1.0)
            except ValueError:
                continue
            waves.append(w)
            fluxes.append(f)
            errs.append(e)
    wave = np.asarray(waves, dtype=float)
    flux = np.asarray(fluxes, dtype=float)
    error = np.asarray(errs, dtype=float)

    ds = VoigtFit.DataSet(z_sys)
    ds.verbose = False
    ds.cheb_order = -1 if normalized else cheb_order
    ds.add_data(wave, flux, res_kms, err=error, normalized=normalized)
    ions = []
    for tag in line_tags:
        ds.add_line(tag, velspan=velspan_kms)
        ion = str(ds.lines[tag].ion)
        if ion not in ions:
            ions.append(ion)
    c_kms = 299792.458
    for ion in ions:
        primary_tag = next(t for t in line_tags if str(ds.lines[t].ion) == ion)
        lam0 = float(ds.lines[primary_tag].l0)
        vel_grid = c_kms * (wave / (lam0 * (1.0 + z_sys)) - 1.0)
        in_win = np.abs(vel_grid) <= 0.8 * velspan_kms
        v_win = vel_grid[in_win] if np.any(in_win) else vel_grid
        f_win = flux[in_win] if np.any(in_win) else flux
        med = float(np.median(f_win))
        v_deep = float(v_win[int(np.argmin(f_win / med if med > 0.0 else f_win))])
        v_inits = [v_deep] if n_components == 1 else [
            float(np.clip(v_deep + off, -0.8 * velspan_kms, 0.8 * velspan_kms))
            for off in np.linspace(-min(0.25 * velspan_kms, 25.0 * (n_components - 1)),
                                   min(0.25 * velspan_kms, 25.0 * (n_components - 1)), n_components)
        ]
        for v_init in v_inits:
            ds.add_component_velocity(ion, v_init, initial_b, initial_log_n)
    ds.prepare_dataset(norm=False, mask=False, verbose=False, check_lines=False)
    ds.fit(verbose=False)

    n_reg = len(ds.regions)
    fig, axes = plt.subplots(n_reg, 1, figsize=(7.0, 3.2 * max(n_reg, 1)), dpi=120, squeeze=False)
    for r_idx, reg in enumerate(ds.regions):
        ax = axes[r_idx, 0]
        vel = np.asarray(reg.get_velocity(z_sys), dtype=float)
        prof = np.asarray(reg.evaluate_region(ds.best_fit, z_sys=z_sys), dtype=float)
        if ds.cheb_order >= 0:
            cont = np.asarray(evaluate_continuum(reg.wl, ds.best_fit, r_idx), dtype=float)
            fnorm = np.asarray(reg.flux, dtype=float) / cont
            enorm = np.asarray(reg.err, dtype=float) / cont
        else:
            fnorm = np.asarray(reg.flux, dtype=float)
            enorm = np.asarray(reg.err, dtype=float)
        ax.step(vel, fnorm, where="mid", color="#1f4e78", lw=1.1, label="Data")
        ax.fill_between(vel, fnorm - enorm, fnorm + enorm, step="mid", color="#1f4e78", alpha=0.18)
        ax.plot(vel, prof, color="#d95f02", lw=1.6, label="VoigtFit model")
        ax.axhline(1.0, color="#666666", ls="--", lw=0.8)
        lbl = ", ".join(str(l.tag) for l in reg.lines)
        ax.set_ylabel("Normalized flux")
        ax.set_title(f"{lbl} (z_sys={z_sys:.4f})")
        ax.legend(frameon=False, fontsize=8)
    axes[-1, 0].set_xlabel("Velocity (km/s)")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def fit(ctx, inputs, options):
    ctx.progress(None, "running VoigtFit multi-component profile fit")
    res = compute(inputs["spectrum"], options, log=ctx.log)
    ctx.engine("Voigt profile fit", "VoigtFit", res["voigtfit_version"], module="VoigtFit")
    ctx.progress(0.7, "writing results")

    comp_cols = [
        {"id": "ion", "label": "Ion"},
        {"id": "component_index", "label": "Comp"},
        {"id": "v_kms", "label": "$v$", "unit": "km/s"},
        {"id": "v_err_kms", "label": "$\\sigma(v)$", "unit": "km/s"},
        {"id": "b_kms", "label": "$b$", "unit": "km/s"},
        {"id": "b_err_kms", "label": "$\\sigma(b)$", "unit": "km/s"},
        {"id": "log_n", "label": "$\\log_{10} N$", "unit": "cm^-2"},
        {"id": "log_n_err", "label": "$\\sigma(\\log_{10} N)$"},
    ]
    rel = ctx.write_json(
        "components.json",
        _table(comp_cols, [[row[c["id"]] for c in comp_cols] for row in res["components"]]),
    )
    ctx.artifact("table", rel, "VoigtFit fitted components")

    tot_cols = [
        {"id": "ion", "label": "Ion"},
        {"id": "n_components", "label": "Components"},
        {"id": "log_n_total", "label": "$\\log_{10} N_{\\rm tot}$", "unit": "cm^-2"},
        {"id": "log_n_total_err", "label": "$\\sigma(\\log_{10} N_{\\rm tot})$"},
    ]
    rel = ctx.write_json(
        "totals.json",
        _table(tot_cols, [[row[c["id"]] for c in tot_cols] for row in res["totals"]]),
    )
    ctx.artifact("table", rel, "VoigtFit total column densities")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"] and not str(inputs["spectrum"]).lower().endswith(".fits"):
        ctx.progress(0.85, "plotting VoigtFit regions")
        try:
            _figure(inputs["spectrum"], options, ctx.out_dir / "fit.png")
            ctx.artifact("figure", "artifacts/fit.png", "VoigtFit best-fit absorption profiles")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    first_tot = res["totals"][0] if res["totals"] else {}
    return {
        "voigtfit_version": res["voigtfit_version"],
        "chi2_red": res["chi2_red"],
        "n_components": len(res["components"]),
        "log_n_total": first_tot.get("log_n_total"),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with VoigtFit directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight VoigtFit lab run with VoigtFit directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['spectrum']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('chi2_red =', res['chi2_red'], 'totals =', res['totals'])\n"
    )
