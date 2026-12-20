"""rbcodes lab adapter: continuum fit, EW, AODM logN, and kinematics via rbcodes.

`compute` is the whole science path and imports only stdlib, numpy, and rbcodes (plus astropy
for optional FITS inputs). The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(spec_path, opt, log=print):
    """Read a 1D spectrum, shift to absorber frame, fit Legendre continuum, and run rb_spec.compute_EW."""
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import numpy as np

    try:
        import rbcodes
        from rbcodes.GUIs.rb_spec import rb_spec
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'rbcodes'. Install the 'cgm' managed environment "
            "(or run: pip install git+https://github.com/rongmon/rbcodes.git)."
        ) from exc

    try:
        rb_version = meta.version("rbcodes")
    except Exception:
        rb_version = str(getattr(rbcodes, "__version__", "installed"))

    v_min = float(opt["v_min_kms"])
    v_max = float(opt["v_max_kms"])
    if v_min >= v_max:
        raise ValueError(f"v_min_kms ({v_min}) must be strictly less than v_max_kms ({v_max})")

    rest_wave = float(opt["rest_wavelength_a"])
    z_abs = float(opt["z_abs"])
    half_w = float(opt["slice_half_width_kms"])
    poly_order = int(opt["poly_order"])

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
                    # Skip a single ASCII column header line (e.g., WAVE FLUX ERROR)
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
        raise ValueError(f"Spectrum has only {wave.size} rows; need at least 16 pixels for continuum fitting")
    if not (np.all(np.isfinite(wave)) and np.all(np.isfinite(flux)) and np.all(np.isfinite(error))):
        raise ValueError("Spectrum contains NaN or non-finite values")
    if np.any(np.diff(wave) <= 0.0):
        raise ValueError("Spectrum wavelength array must be strictly increasing")
    if np.any(error <= 0.0):
        raise ValueError("Spectrum 1-sigma error array must be strictly positive (> 0)")

    c_kms = 299792.458
    lam_obs = rest_wave * (1.0 + z_abs)
    lam_lo = lam_obs * (1.0 + v_min / c_kms)
    lam_hi = lam_obs * (1.0 + v_max / c_kms)
    if wave[0] > lam_lo or wave[-1] < lam_hi:
        raise ValueError(
            f"Spectrum coverage [{wave[0]:.2f}, {wave[-1]:.2f}] A does not cover requested "
            f"[{lam_lo:.2f}, {lam_hi:.2f}] A for rest_wavelength_a={rest_wave}, z_abs={z_abs}"
        )

    log(f"rbcodes {rb_version}: loaded {wave.size} pixels covering [{wave[0]:.2f}, {wave[-1]:.2f}] A")
    spec = rb_spec.from_data(wave, flux, error)
    spec.shift_spec(z_abs)
    spec.slice_spec(rest_wave, -half_w, half_w, use_vel=True)
    spec.fit_continuum(mask=[v_min, v_max], Legendre=poly_order, use_weights=True)
    spec.compute_EW(rest_wave, vmin=v_min, vmax=v_max, SNR=True)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    ew_a = fin(getattr(spec, "W", None))
    ew_err_a = fin(getattr(spec, "W_e", None))
    return {
        "rbcodes_version": rb_version,
        "rest_wavelength_a": rest_wave,
        "z_abs": z_abs,
        "v_min_kms": v_min,
        "v_max_kms": v_max,
        "poly_order": poly_order,
        "n_pixels": int(wave.size),
        "trans_wave": fin(getattr(spec, "trans_wave", None)),
        "fval": fin(getattr(spec, "fval", None)),
        "ew_rest_a": ew_a,
        "ew_rest_err_a": ew_err_a,
        "ew_rest_ma": (ew_a * 1000.0) if ew_a is not None else None,
        "ew_rest_err_ma": (ew_err_a * 1000.0) if ew_err_a is not None else None,
        "log_n_aodm": fin(getattr(spec, "logN", None)),
        "log_n_aodm_err": fin(getattr(spec, "logN_e", None)),
        "v_centroid_kms": fin(getattr(spec, "vel_centroid", None)),
        "v_90_kms": fin(getattr(spec, "v90", None)),
        "v_05_kms": fin(getattr(spec, "v05", None)),
        "v_50_kms": fin(getattr(spec, "v50", None)),
        "v_95_kms": fin(getattr(spec, "v95", None)),
    }


def _figure(spec_path, opt, png_path):
    """Plot observed flux, fitted Legendre continuum, and integration window via rbcodes."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    from rbcodes.GUIs.rb_spec import rb_spec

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
    spec = rb_spec.from_data(np.asarray(waves), np.asarray(fluxes), np.asarray(errs))
    spec.shift_spec(float(opt["z_abs"]))
    spec.slice_spec(float(opt["rest_wavelength_a"]), -float(opt["slice_half_width_kms"]),
                    float(opt["slice_half_width_kms"]), use_vel=True)
    spec.fit_continuum(mask=[float(opt["v_min_kms"]), float(opt["v_max_kms"])],
                       Legendre=int(opt["poly_order"]), use_weights=True)

    fig, ax = plt.subplots(figsize=(7.0, 4.0), dpi=120)
    vel = np.asarray(spec.velo, dtype=float)
    fnorm = np.asarray(spec.fnorm, dtype=float)
    enorm = np.asarray(spec.enorm, dtype=float)
    ax.step(vel, fnorm, where="mid", color="#1f4e78", lw=1.2, label="Normalized flux")
    ax.fill_between(vel, fnorm - enorm, fnorm + enorm, step="mid", color="#1f4e78", alpha=0.18)
    ax.axhline(1.0, color="#666666", ls="--", lw=0.9)
    ax.axvspan(float(opt["v_min_kms"]), float(opt["v_max_kms"]), color="#d95f02", alpha=0.12, label="EW window")
    ax.set_xlabel("Velocity (km/s)")
    ax.set_ylabel("Normalized flux")
    ax.set_title(f"rbcodes absorption profile ($\\lambda_0={opt['rest_wavelength_a']:.2f}$ A, z={opt['z_abs']:.4f})")
    ax.legend(frameon=False, fontsize=8)
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def measure(ctx, inputs, options):
    ctx.progress(None, "running rbcodes continuum fit and EW/AODM")
    res = compute(inputs["spectrum"], options, log=ctx.log)
    ctx.engine("continuum, EW, AODM, kinematics", "rbcodes", res["rbcodes_version"], module="rbcodes")
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "rest_wavelength_a", "label": "Rest wave", "unit": "A"},
        {"id": "z_abs", "label": "z_abs"},
        {"id": "ew_rest_ma", "label": "$W_r$", "unit": "mA"},
        {"id": "ew_rest_err_ma", "label": "$\\sigma(W_r)$", "unit": "mA"},
        {"id": "log_n_aodm", "label": "$\\log_{10} N_{\\rm AODM}$", "unit": "cm^-2"},
        {"id": "log_n_aodm_err", "label": "$\\sigma(\\log_{10} N)$"},
        {"id": "v_centroid_kms", "label": "$v_{\\rm cent}$", "unit": "km/s"},
        {"id": "v_90_kms", "label": "$v_{90}$", "unit": "km/s"},
    ]
    rel = ctx.write_json("measurements.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "rbcodes EW & AODM measurements")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"] and not str(inputs["spectrum"]).lower().endswith(".fits"):
        ctx.progress(0.85, "plotting absorption profile")
        try:
            _figure(inputs["spectrum"], options, ctx.out_dir / "spectrum.png")
            ctx.artifact("figure", "artifacts/spectrum.png", "Normalized absorption spectrum")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "rbcodes_version": res["rbcodes_version"],
        "ew_rest_ma": res["ew_rest_ma"],
        "log_n_aodm": res["log_n_aodm"],
        "v_90_kms": res["v_90_kms"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with rbcodes directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight rbcodes lab run with rbcodes directly.\n\n'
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
        "    print('W_r =', res['ew_rest_ma'], 'mA, logN =', res['log_n_aodm'])\n"
    )
