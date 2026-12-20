"""SWIFT lab adapter: SPH snapshot inspection and gas phase diagnostics via swiftsimio.

`compute` is the whole science path and imports only stdlib, numpy, h5py, and swiftsimio.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(snap_path, opt, log=print):
    """Load a SWIFT HDF5 snapshot with swiftsimio.load and extract units, masses, and gas phase stats."""
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import numpy as np

    try:
        import h5py
        import swiftsimio as sw
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'swiftsimio' (or 'h5py'). "
            "Install the 'cgm' managed environment (or run: pip install swiftsimio h5py)."
        ) from exc

    try:
        sw_version = meta.version("swiftsimio")
    except Exception:
        sw_version = str(getattr(sw, "__version__", "installed"))

    p = Path(snap_path)
    if not p.is_file():
        raise ValueError(f"SWIFT snapshot not found: {p}")
    with p.open("rb") as fh:
        if fh.read(8) != b"\x89HDF\r\n\x1a\n":
            raise ValueError(f"{p.name} is not a valid HDF5 file (missing HDF5 magic bytes)")

    with h5py.File(p, "r") as h5:
        keys = set(h5.keys())
        if "Header" not in keys or ("Units" not in keys and "Cosmology" not in keys):
            raise ValueError(
                f"{p.name} does not match SWIFT HDF5 layout (requires /Header and /Units or /Cosmology; "
                f"found {sorted(keys)})"
            )

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    data = sw.load(str(p))
    meta_obj = data.metadata

    boxsize_mpc = []
    raw_box = getattr(meta_obj, "boxsize", None)
    if raw_box is not None:
        if hasattr(raw_box, "to"):
            try:
                raw_box = raw_box.to("Mpc")
            except Exception:
                pass
        vals = getattr(raw_box, "value", raw_box)
        try:
            for v in vals:
                fv = fin(v)
                if fv is not None:
                    boxsize_mpc.append(fv)
        except TypeError:
            fv = fin(vals)
            if fv is not None:
                boxsize_mpc.append(fv)

    n_gas = int(getattr(meta_obj, "n_gas", 0) or 0)
    n_dm = int(getattr(meta_obj, "n_dark_matter", 0) or 0)
    n_stars = int(getattr(meta_obj, "n_stars", 0) or 0)
    n_bh = int(getattr(meta_obj, "n_black_holes", 0) or 0)

    def sum_mass_msun(part_attr):
        part = getattr(data, part_attr, None)
        if part is None:
            return None
        masses = getattr(part, "masses", None)
        if masses is None:
            return None
        try:
            m_msun = masses.to("Msun") if hasattr(masses, "to") else masses
            arr = np.asarray(getattr(m_msun, "value", m_msun), dtype=float)
            if arr.size == 0:
                return None
            tot = float(np.nansum(arr))
            return tot if math.isfinite(tot) and tot >= 0.0 else None
        except Exception:
            return None

    gas_mass = sum_mass_msun("gas") if n_gas > 0 else None
    dm_mass = sum_mass_msun("dark_matter") if n_dm > 0 else None
    star_mass = sum_mass_msun("stars") if n_stars > 0 else None
    m_tot = (gas_mass or 0.0) + (dm_mass or 0.0) + (star_mass or 0.0)
    f_gas = (gas_mass / m_tot) if (gas_mass is not None and m_tot > 0.0) else None
    f_baryon = (((gas_mass or 0.0) + (star_mass or 0.0)) / m_tot) if ((gas_mass is not None or star_mass is not None) and m_tot > 0.0) else None

    median_log_nh = None
    median_log_t = None
    hot_frac = None
    cool_frac = None
    t_thresh = float(opt["t_hot_k"])
    gas_part = getattr(data, "gas", None)
    if gas_part is not None and getattr(gas_part, "densities", None) is not None and getattr(gas_part, "temperatures", None) is not None:
        try:
            dens = gas_part.densities.to("g/cm**3") if hasattr(gas_part.densities, "to") else gas_part.densities
            temps = gas_part.temperatures.to("K") if hasattr(gas_part.temperatures, "to") else gas_part.temperatures
            mh_g = 1.6735575e-24
            nh_arr = np.asarray(getattr(dens, "value", dens), dtype=float) / mh_g
            t_arr = np.asarray(getattr(temps, "value", temps), dtype=float)
            if getattr(gas_part, "masses", None) is not None:
                m_obj = gas_part.masses.to("Msun") if hasattr(gas_part.masses, "to") else gas_part.masses
                w_arr = np.asarray(getattr(m_obj, "value", m_obj), dtype=float)
            else:
                w_arr = np.ones_like(nh_arr)
            valid = np.isfinite(nh_arr) & (nh_arr > 0.0) & np.isfinite(t_arr) & (t_arr > 0.0) & np.isfinite(w_arr) & (w_arr > 0.0)
            if np.any(valid):
                median_log_nh = fin(np.median(np.log10(nh_arr[valid])))
                median_log_t = fin(np.median(np.log10(t_arr[valid])))
                w_sum = float(np.sum(w_arr[valid]))
                if w_sum > 0.0:
                    hot_frac = fin(float(np.sum(w_arr[valid][t_arr[valid] >= t_thresh])) / w_sum)
                    cool_frac = fin(float(np.sum(w_arr[valid][t_arr[valid] < t_thresh])) / w_sum)
        except Exception as exc:
            log(f"gas phase stats skipped: {exc}")

    redshift = fin(getattr(meta_obj, "redshift", None))
    scale_factor = fin(getattr(meta_obj, "scale_factor", None))
    log(f"swiftsimio {sw_version}: loaded {p.name}, z={redshift}, n_gas={n_gas}, n_dm={n_dm}")
    return {
        "swiftsimio_version": sw_version,
        "redshift": redshift,
        "scale_factor": scale_factor,
        "boxsize_mpc": boxsize_mpc,
        "n_gas": n_gas,
        "n_dark_matter": n_dm,
        "n_stars": n_stars,
        "n_black_holes": n_bh,
        "gas_mass_total_msun": gas_mass,
        "dm_mass_total_msun": dm_mass,
        "stellar_mass_total_msun": star_mass,
        "f_gas_global": f_gas,
        "f_baryon_global": f_baryon,
        "median_log_nh_cm3": median_log_nh,
        "median_log_t_k": median_log_t,
        "hot_gas_fraction": hot_frac,
        "cool_gas_fraction": cool_frac,
    }


def _figure(snap_path, opt, png_path):
    """Plot SWIFT gas density-temperature phase diagram via swiftsimio."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    import swiftsimio as sw

    data = sw.load(str(snap_path))
    gas = getattr(data, "gas", None)
    fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=120)
    if gas is not None and getattr(gas, "densities", None) is not None and getattr(gas, "temperatures", None) is not None:
        nh = np.asarray(gas.densities.to("g/cm**3").value, dtype=float) / 1.6735575e-24
        temp = np.asarray(gas.temperatures.to("K").value, dtype=float)
        ok = np.isfinite(nh) & (nh > 0) & np.isfinite(temp) & (temp > 0)
        ax.scatter(np.log10(nh[ok]), np.log10(temp[ok]), s=18, alpha=0.8, color="#1f4e78")
        ax.axhline(np.log10(float(opt["t_hot_k"])), color="#d95f02", ls="--", lw=1.0, label="Hot threshold")
        ax.set_xlabel(r"$\log_{10}(n_{\rm H}/\mathrm{cm}^{-3})$")
        ax.set_ylabel(r"$\log_{10}(T/\mathrm{K})$")
        ax.legend(frameon=False, fontsize=8)
    else:
        ax.text(0.5, 0.5, f"SWIFT snapshot (n_gas={data.metadata.n_gas})", ha="center", va="center")
    ax.set_title("SWIFT gas phase diagram (swiftsimio)")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def inspect_swift(ctx, inputs, options):
    ctx.progress(None, "loading SWIFT snapshot with swiftsimio")
    res = compute(inputs["snapshot"], options, log=ctx.log)
    ctx.engine("load snapshot, convert units, phase stats", "swiftsimio", res["swiftsimio_version"],
               module="swiftsimio")
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "redshift", "label": "Redshift"},
        {"id": "n_gas", "label": "Gas"},
        {"id": "n_dark_matter", "label": "DM"},
        {"id": "n_stars", "label": "Stars"},
        {"id": "f_gas_global", "label": "$f_{\\rm gas}$"},
        {"id": "median_log_nh_cm3", "label": "med $\\log n_H$", "unit": "cm^-3"},
        {"id": "median_log_t_k", "label": "med $\\log T$", "unit": "K"},
    ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "SWIFT snapshot summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting gas phase diagram")
        try:
            _figure(inputs["snapshot"], options, ctx.out_dir / "phase.png")
            ctx.artifact("figure", "artifacts/phase.png", "SWIFT gas phase diagram")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "swiftsimio_version": res["swiftsimio_version"],
        "redshift": res["redshift"],
        "n_gas": res["n_gas"],
        "f_gas_global": res["f_gas_global"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with swiftsimio directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight SWIFT lab run with swiftsimio directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['snapshot']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('n_gas =', res['n_gas'], 'f_gas =', res['f_gas_global'])\n"
    )
