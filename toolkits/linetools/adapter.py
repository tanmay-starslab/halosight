"""linetools lab adapter: line identification, rest EW, and AODM logN via linetools.

`compute` is the whole science path and imports only stdlib, numpy, astropy, and linetools.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(spec_path, opt, log=print):
    """Read a 1D spectrum, build XSpectrum1D, query LineList, and run AbsLine.measure_restew/measure_aodm."""
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import re
    import warnings
    import numpy as np

    try:
        import linetools  # noqa: F401
        from astropy import units as u
        from linetools.lists.linelist import LineList
        from linetools.spectra.xspectrum1d import XSpectrum1D
        from linetools.spectralline import AbsLine
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'linetools'. Install the 'cgm' managed environment "
            "(or run: pip install linetools)."
        ) from exc

    try:
        lt_version = meta.version("linetools")
    except Exception:
        lt_version = "installed"

    v_min = float(opt["v_min_kms"])
    v_max = float(opt["v_max_kms"])
    if v_min >= v_max:
        raise ValueError(f"v_min_kms ({v_min}) must be strictly less than v_max_kms ({v_max})")

    z_abs = float(opt["z_abs"])
    if not math.isfinite(z_abs):
        raise ValueError("z_abs must be finite")

    linelist_name = str(opt["linelist"])
    snr_threshold = float(opt["snr_threshold"])
    max_lines = int(opt["max_lines"])
    normalized = bool(opt["normalized"])
    poly_order = int(opt["poly_order"])

    p = Path(spec_path)
    cont_in = None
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
            c_key = next((cols[k] for k in ("cont", "continuum", "co") if k in cols), None)
            if not (w_key and f_key):
                raise ValueError("FITS table must contain WAVE/WAVELENGTH and FLUX columns")
            wave = np.asarray(data[w_key], dtype=float)
            if w_key.lower() == "loglam":
                wave = 10.0 ** wave
            flux = np.asarray(data[f_key], dtype=float)
            if e_key:
                err_raw = np.asarray(data[e_key], dtype=float)
                error = np.where(err_raw > 0, 1.0 / np.sqrt(err_raw), 0.0) if e_key.lower() == "ivar" else err_raw
            else:
                error = np.full_like(flux, max(1e-3, 0.05 * float(np.nanmedian(np.abs(flux)))))
            if c_key:
                cont_in = np.asarray(data[c_key], dtype=float)
    else:
        delim_opt = opt.get("delimiter", "auto")
        delim_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = delim_map[delim_opt]
        waves, fluxes, errs, conts = [], [], [], []
        has_cont_col = True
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
                    c_val = float(parts[3]) if len(parts) >= 4 else None
                except ValueError:
                    if not waves:
                        continue
                    raise ValueError(f"Non-numeric spectrum row encountered: {line!r}")
                waves.append(w)
                fluxes.append(f)
                errs.append(e)
                if c_val is None:
                    has_cont_col = False
                else:
                    conts.append(c_val)
        wave = np.asarray(waves, dtype=float)
        flux = np.asarray(fluxes, dtype=float)
        error = np.asarray(errs, dtype=float)
        if has_cont_col and len(conts) == len(waves):
            cont_in = np.asarray(conts, dtype=float)

    if wave.size < 16:
        raise ValueError(f"Spectrum has only {wave.size} rows; need at least 16 pixels for line analysis")
    if not (np.all(np.isfinite(wave)) and np.all(np.isfinite(flux)) and np.all(np.isfinite(error))):
        raise ValueError("Spectrum contains NaN or non-finite values")
    if np.any(np.diff(wave) <= 0.0):
        raise ValueError("Spectrum wavelength array must be strictly increasing")
    if np.any(error <= 0.0):
        raise ValueError("Spectrum 1-sigma error array must be strictly positive (> 0)")

    if cont_in is not None:
        if not np.all(np.isfinite(cont_in)) or np.any(cont_in <= 0.0):
            raise ValueError("Spectrum continuum column must be finite and strictly positive (> 0)")
        cont = cont_in
    elif normalized:
        cont = np.ones_like(flux)
    else:
        # Iterative sigma-clipped Legendre continuum for unnormalized spectra
        mask = np.ones(wave.size, dtype=bool)
        deg = min(max(0, poly_order), max(0, wave.size - 2))
        cont = np.full_like(flux, float(np.median(flux)))
        for _ in range(5):
            if int(np.sum(mask)) <= deg + 2:
                break
            poly = np.polynomial.Legendre.fit(wave[mask], flux[mask], deg=deg, domain=[wave[0], wave[-1]])
            cont_try = poly(wave)
            resid = flux - cont_try
            med_r = float(np.median(resid[mask]))
            mad = float(np.median(np.abs(resid[mask] - med_r)))
            sigma = max(1.4826 * mad, float(np.median(error[mask])), 1e-6)
            new_mask = (resid >= -1.8 * sigma) & (resid <= 3.5 * sigma)
            if int(np.sum(new_mask)) >= deg + 3:
                mask = new_mask
            cont = cont_try
        if not np.all(np.isfinite(cont)) or np.any(cont <= 0.0):
            cont = np.maximum(cont, max(float(np.median(flux)), 1e-3))

    log(f"linetools {lt_version}: loaded {wave.size} pixels covering [{wave[0]:.2f}, {wave[-1]:.2f}] A")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        xspec = XSpectrum1D.from_tuple((wave * u.AA, flux, error, cont))
        ll = LineList(linelist_name, verbose=False)

    w_min_rest = (float(wave[0]) / (1.0 + z_abs)) * u.AA
    w_max_rest = (float(wave[-1]) / (1.0 + z_abs)) * u.AA
    avail = ll.available_transitions((w_min_rest, w_max_rest), n_max_tuple=None)
    if avail is None:
        raw_rows = []
    elif isinstance(avail, dict):
        raw_rows = [avail]
    else:
        raw_rows = list(avail)

    def _scalar(val):
        if hasattr(val, "value"):
            val = val.value
        return float(val)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    candidates = []
    for row in raw_rows:
        try:
            wrest = _scalar(row["wrest"])
            f_osc = _scalar(row["f"])
            gamma = _scalar(row["gamma"])
            name_str = str(row["name"]).strip()
        except Exception:
            continue
        if wrest <= 0.0 or not math.isfinite(wrest):
            continue
        parts = name_str.split()
        if len(parts) >= 2 and re.fullmatch(r"[IVX]+", parts[1]):
            ion_lbl = f"{parts[0]} {parts[1]}"
        else:
            ion_lbl = parts[0] if parts else name_str
        candidates.append((ion_lbl, name_str, wrest, f_osc, gamma))

    candidates.sort(key=lambda c: -(c[3] * c[2]))
    candidates = candidates[:max_lines]

    c_kms = 299792.458
    norm_flux = flux / cont
    norm_err = error / cont

    lines_out = []
    for ion_lbl, transition, wrest, f_osc, gamma in candidates:
        obs_w = wrest * (1.0 + z_abs)
        if obs_w < wave[0] or obs_w > wave[-1]:
            continue
        r_w = wave / obs_w
        vel = c_kms * (r_w * r_w - 1.0) / (r_w * r_w + 1.0)
        in_win = (vel >= v_min) & (vel <= v_max)
        if int(np.sum(in_win)) < 3:
            continue

        al = AbsLine(wrest * u.AA, z=z_abs, linelist=ll)
        al.analy["spec"] = xspec
        al.limits.set([v_min, v_max] * u.km / u.s)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            al.measure_restew()
            al.measure_aodm()

        ew_q = al.attrib.get("EW")
        sig_ew_q = al.attrib.get("sig_EW")
        ew_ma = fin(ew_q.to_value(u.AA) * 1000.0) if ew_q is not None else None
        ew_err_ma = fin(sig_ew_q.to_value(u.AA) * 1000.0) if sig_ew_q is not None else None
        log_n = fin(al.attrib.get("logN"))
        log_n_err = fin(al.attrib.get("sig_logN"))
        flag_n = int(al.attrib.get("flag_N", 0))

        nf_w = norm_flux[in_win]
        ne_w = np.maximum(norm_err[in_win], 1e-6)
        v_w = vel[in_win]
        depth = 1.0 - nf_w
        snr_pix = depth / ne_w
        peak_i = int(np.argmax(snr_pix))
        peak_snr = float(snr_pix[peak_i])
        peak_depth = float(depth[peak_i])
        v_peak = float(v_w[peak_i])
        ew_snr = (ew_ma / max(ew_err_ma, 1e-6)) if (ew_ma is not None and ew_err_ma is not None and ew_err_ma > 0.0) else 0.0
        detected = bool((ew_snr >= snr_threshold and (ew_ma or 0.0) > 0.0) or (peak_snr >= snr_threshold and peak_depth > 0.05))

        lines_out.append({
            "ion": ion_lbl,
            "transition": transition,
            "wrest_a": round(wrest, 4),
            "obs_wave_a": round(obs_w, 4),
            "f_osc": fin(f_osc),
            "gamma_s_inv": fin(gamma),
            "ew_rest_ma": round(ew_ma, 2) if ew_ma is not None else None,
            "ew_rest_err_ma": round(ew_err_ma, 2) if ew_err_ma is not None else None,
            "log_n_aodm": round(log_n, 4) if log_n is not None else None,
            "log_n_aodm_err": round(log_n_err, 4) if log_n_err is not None else None,
            "flag_n": flag_n,
            "v_peak_kms": round(v_peak, 2),
            "snr_peak": round(peak_snr, 2),
            "detected": detected,
        })

    if not lines_out:
        raise ValueError(
            f"No transitions from LineList({linelist_name!r}) fall inside [{wave[0]:.2f}, {wave[-1]:.2f}] A at z_abs={z_abs}"
        )

    lines_out.sort(key=lambda r: (not r["detected"], -(r["snr_peak"] or 0.0)))

    # Ion-level reconciliation across measured transitions
    by_ion = {}
    for row in lines_out:
        by_ion.setdefault(row["ion"], []).append(row)
    ions_out = []
    for ion, rows in by_ion.items():
        det_rows = [r for r in rows if r["detected"] and r["log_n_aodm"] is not None]
        good = [r for r in det_rows if r["flag_n"] == 1 and r["log_n_aodm_err"] is not None and r["log_n_aodm_err"] > 0.0]
        if good:
            weights = np.array([1.0 / (r["log_n_aodm_err"] ** 2) for r in good], dtype=float)
            vals = np.array([r["log_n_aodm"] for r in good], dtype=float)
            log_n_rec = float(np.sum(weights * vals) / np.sum(weights))
            log_n_err_rec = float(1.0 / np.sqrt(np.sum(weights)))
            status = "detected"
        elif det_rows:
            best = max(det_rows, key=lambda r: r["snr_peak"] or 0.0)
            log_n_rec = best["log_n_aodm"]
            log_n_err_rec = best["log_n_aodm_err"]
            status = "saturated_or_limit"
        else:
            log_n_rec = None
            log_n_err_rec = None
            status = "non_detection"
        ions_out.append({
            "ion": ion,
            "n_transitions": len(rows),
            "n_detected": len([r for r in rows if r["detected"]]),
            "log_n_reconciled": round(log_n_rec, 4) if log_n_rec is not None else None,
            "log_n_reconciled_err": round(log_n_err_rec, 4) if log_n_err_rec is not None else None,
            "status": status,
        })

    return {
        "linetools_version": lt_version,
        "linelist": linelist_name,
        "z_abs": z_abs,
        "v_min_kms": v_min,
        "v_max_kms": v_max,
        "snr_threshold": snr_threshold,
        "normalized": normalized,
        "n_pixels": int(wave.size),
        "n_measured": len(lines_out),
        "n_detected": sum(1 for r in lines_out if r["detected"]),
        "lines": lines_out,
        "ions": ions_out,
    }


def _figure(spec_path, opt, res, png_path):
    """Plot velocity profiles for up to 4 top measured transitions."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    waves, fluxes, errs, conts = [], [], [], []
    has_cont = True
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
                c_val = float(parts[3]) if len(parts) >= 4 else None
            except ValueError:
                continue
            waves.append(w)
            fluxes.append(f)
            errs.append(e)
            if c_val is None:
                has_cont = False
            else:
                conts.append(c_val)
    wave = np.asarray(waves, dtype=float)
    flux = np.asarray(fluxes, dtype=float)
    error = np.asarray(errs, dtype=float)
    if has_cont and len(conts) == len(waves):
        cont = np.asarray(conts, dtype=float)
    elif bool(opt["normalized"]):
        cont = np.ones_like(flux)
    else:
        med = float(np.median(flux))
        cont = np.full_like(flux, med if med > 0.0 else 1.0)
    fnorm = flux / cont
    enorm = error / cont

    plot_lines = res["lines"][:4]
    n_panels = max(len(plot_lines), 1)
    fig, axes = plt.subplots(n_panels, 1, figsize=(7.0, 2.8 * n_panels), dpi=120, squeeze=False)
    c_kms = 299792.458
    z_abs = float(opt["z_abs"])
    v_min = float(opt["v_min_kms"])
    v_max = float(opt["v_max_kms"])
    half_span = max(abs(v_min), abs(v_max), 250.0) * 1.6

    for idx, row in enumerate(plot_lines):
        ax = axes[idx, 0]
        obs_w = float(row["wrest_a"]) * (1.0 + z_abs)
        vel = c_kms * ((wave / obs_w) ** 2 - 1.0) / ((wave / obs_w) ** 2 + 1.0)
        sel = np.abs(vel) <= half_span
        ax.step(vel[sel], fnorm[sel], where="mid", color="#1f4e78", lw=1.1, label="Normalized flux")
        ax.fill_between(vel[sel], fnorm[sel] - enorm[sel], fnorm[sel] + enorm[sel], step="mid", color="#1f4e78", alpha=0.18)
        ax.axhline(1.0, color="#666666", ls="--", lw=0.8)
        ax.axvspan(v_min, v_max, color="#d95f02", alpha=0.12, label="AODM/EW window")
        tag = f"{row['transition']} ({row['wrest_a']:.2f} A)"
        if row["detected"] and row["log_n_aodm"] is not None:
            tag += f" — logN={row['log_n_aodm']:.2f}"
        ax.set_ylabel("Norm. flux")
        ax.set_title(tag)
        ax.legend(frameon=False, fontsize=8)
    axes[-1, 0].set_xlabel("Velocity (km/s)")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze(ctx, inputs, options):
    ctx.progress(None, "identifying transitions and measuring EW/AODM with linetools")
    res = compute(inputs["spectrum"], options, log=ctx.log)
    ctx.engine("LineList, XSpectrum1D, AbsLine", "linetools", res["linetools_version"], module="linetools")
    ctx.progress(0.7, "writing results")

    line_cols = [
        {"id": "transition", "label": "Transition"},
        {"id": "wrest_a", "label": "Rest wave", "unit": "A"},
        {"id": "ew_rest_ma", "label": "$W_r$", "unit": "mA"},
        {"id": "ew_rest_err_ma", "label": "$\\sigma(W_r)$", "unit": "mA"},
        {"id": "log_n_aodm", "label": "$\\log_{10} N_{\\rm AODM}$", "unit": "cm^-2"},
        {"id": "log_n_aodm_err", "label": "$\\sigma(\\log_{10} N)$"},
        {"id": "flag_n", "label": "Flag"},
        {"id": "snr_peak", "label": "Peak S/N"},
        {"id": "detected", "label": "Detected"},
    ]
    rel = ctx.write_json(
        "lines.json",
        _table(line_cols, [[row[c["id"]] for c in line_cols] for row in res["lines"]]),
    )
    ctx.artifact("table", rel, "linetools transition measurements")

    ion_cols = [
        {"id": "ion", "label": "Ion"},
        {"id": "n_transitions", "label": "Transitions"},
        {"id": "n_detected", "label": "Detected"},
        {"id": "log_n_reconciled", "label": "$\\log_{10} N$", "unit": "cm^-2"},
        {"id": "log_n_reconciled_err", "label": "$\\sigma(\\log_{10} N)$"},
        {"id": "status", "label": "Status"},
    ]
    rel = ctx.write_json(
        "ions.json",
        _table(ion_cols, [[row[c["id"]] for c in ion_cols] for row in res["ions"]]),
    )
    ctx.artifact("table", rel, "linetools ion-level reconciliation")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"] and not str(inputs["spectrum"]).lower().endswith(".fits"):
        ctx.progress(0.85, "plotting absorption velocity profiles")
        try:
            _figure(inputs["spectrum"], options, res, ctx.out_dir / "lines.png")
            ctx.artifact("figure", "artifacts/lines.png", "linetools absorption velocity profiles")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "linetools_version": res["linetools_version"],
        "n_measured": res["n_measured"],
        "n_detected": res["n_detected"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with linetools directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight linetools lab run with linetools directly.\n\n'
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
        "    print('n_measured =', res['n_measured'], 'n_detected =', res['n_detected'])\n"
    )
