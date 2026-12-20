"""RAMSES lab adapter: confined output_XXXXX AMR directory inspection via osyris and yt.

`compute` is the whole science path and imports only stdlib, numpy, and osyris / yt.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(snap_dir, opt, log=print):
    """Validate a RAMSES output_XXXXX directory and inspect AMR cells via osyris or yt."""
    import importlib.metadata as meta
    import math
    import os
    import re
    import shutil
    import tempfile
    from pathlib import Path
    import numpy as np

    reader_pref = str(opt.get("reader", "auto"))
    if reader_pref not in ("auto", "osyris", "yt"):
        raise ValueError(f"Invalid reader option {reader_pref!r}; expected 'auto', 'osyris', or 'yt'")

    osyris_mod = None
    osyris_version = None
    yt_mod = None
    yt_version = None

    if reader_pref in ("auto", "osyris"):
        try:
            import osyris as _osyris

            osyris_mod = _osyris
            try:
                osyris_version = meta.version("osyris")
            except Exception:
                osyris_version = str(getattr(_osyris, "__version__", "installed"))
        except ImportError as exc:
            if reader_pref == "osyris":
                raise ImportError(
                    "Missing upstream package 'osyris'. "
                    "Install the 'cgm' managed environment (or run: pip install osyris)."
                ) from exc

    if reader_pref in ("auto", "yt"):
        try:
            import yt as _yt

            yt_mod = _yt
            try:
                yt_version = meta.version("yt")
            except Exception:
                yt_version = str(getattr(_yt, "__version__", "installed"))
        except ImportError as exc:
            if reader_pref == "yt":
                raise ImportError(
                    "Missing upstream package 'yt'. "
                    "Install the 'cgm' managed environment (or run: pip install yt)."
                ) from exc

    if osyris_mod is None and yt_mod is None:
        raise ImportError(
            "Missing upstream packages 'osyris' and 'yt'. "
            "Install the 'cgm' managed environment (or run: pip install osyris yt)."
        )

    p = Path(snap_dir)
    if not p.exists():
        raise ValueError(f"RAMSES output directory not found: {p}")
    if not p.is_dir():
        raise ValueError(
            f"RAMSES input must be an output_XXXXX directory (got file {p.name!r})"
        )

    info_matches = []
    for child in sorted(p.iterdir()):
        if child.is_file():
            m = re.match(r"^info_(\d+)\.txt$", child.name)
            if m:
                info_matches.append((int(m.group(1)), m.group(1), child))
    if not info_matches:
        raise ValueError(
            f"{p.name} is not a valid RAMSES output directory (missing info_XXXXX.txt)"
        )

    nout, tag, info_path = info_matches[0]
    if not any(p.glob(f"amr_{tag}.out*")):
        raise ValueError(f"{p.name} is missing AMR files (expected amr_{tag}.out*)")
    if not (any(p.glob(f"hydro_{tag}.out*")) or any(p.glob(f"part_{tag}.out*"))):
        raise ValueError(
            f"{p.name} is missing hydro_{tag}.out* and part_{tag}.out* data files"
        )

    info_meta = {}
    for line in info_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if "=" not in line:
            continue
        k, _, v = line.partition("=")
        info_meta[k.strip()] = v.strip()
    for req_key in ("ncpu", "ndim", "levelmin", "levelmax"):
        if req_key not in info_meta:
            raise ValueError(
                f"{info_path.name} is missing required RAMSES metadata field {req_key!r}"
            )
        try:
            int(info_meta[req_key])
        except ValueError as exc:
            raise ValueError(
                f"{info_path.name} has invalid integer {req_key}={info_meta[req_key]!r}"
            ) from exc

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    KPC_CM = 3.085677581491367e21
    M_SUN_G = 1.98847e33
    PROTON_MASS_G = 1.67262192369e-24
    M_H_G = 1.6735575e-24
    K_B_CGS = 1.380649e-16

    engine_package = None
    engine_version = None
    warnings = []
    ncpu = int(info_meta["ncpu"])
    ndim = int(info_meta["ndim"])
    levelmin = int(info_meta["levelmin"])
    levelmax = int(info_meta["levelmax"])
    aexp = fin(info_meta.get("aexp"))
    redshift = fin(max(0.0, (1.0 / aexp) - 1.0)) if (aexp is not None and aexp > 0.0) else None
    boxlen = fin(info_meta.get("boxlen")) or 1.0
    unit_l = fin(info_meta.get("unit_l"))
    box_size_kpc = fin(boxlen * unit_l / KPC_CM) if (unit_l is not None and unit_l > 0.0) else None
    n_cells = 0
    n_particles = 0
    field_names = []
    rho_cgs = np.empty(0, dtype=float)
    mass_msun = np.empty(0, dtype=float)
    temp_k = np.empty(0, dtype=float)
    z_arr = np.empty(0, dtype=float)

    tmp_stage = None
    try:
        expected_name = f"output_{nout:05d}"
        if p.name == expected_name:
            parent_dir = p.parent
            staged_info = info_path
        else:
            tmp_stage = tempfile.TemporaryDirectory(prefix="halosight_ramses_")
            staged_dir = Path(tmp_stage.name) / expected_name
            try:
                staged_dir.symlink_to(p.resolve())
            except OSError:
                shutil.copytree(p, staged_dir)
            parent_dir = Path(tmp_stage.name)
            staged_info = staged_dir / info_path.name

        if osyris_mod is not None and reader_pref in ("auto", "osyris"):
            try:
                ds_o = osyris_mod.RamsesDataset(nout, path=str(parent_dir)).load(verbose=False)
                meta_o = getattr(ds_o, "meta", {}) or {}
                ncpu = int(meta_o.get("ncpu", ncpu))
                ndim = int(meta_o.get("ndim", ndim))
                levelmin = int(meta_o.get("levelmin", levelmin))
                levelmax = int(meta_o.get("levelmax", levelmax))
                a_o = fin(meta_o.get("aexp"))
                if a_o is not None and a_o > 0.0:
                    aexp = a_o
                    redshift = fin(max(0.0, (1.0 / aexp) - 1.0))
                ul_o = fin(meta_o.get("unit_l"))
                bl_o = fin(meta_o.get("boxlen")) or boxlen
                if ul_o is not None and ul_o > 0.0:
                    box_size_kpc = fin(bl_o * ul_o / KPC_CM)
                n_particles = int(meta_o.get("nparticles", 0) or 0)

                has_mesh = "mesh" in ds_o and "density" in ds_o["mesh"] and len(ds_o["mesh"]["density"]) > 0
                if not has_mesh:
                    raise ValueError(
                        f"osyris could not read hydro density from {p.name} "
                        "(hydro_file_descriptor.txt may be missing or non-CSV)"
                    )

                mesh = ds_o["mesh"]
                field_names = sorted(str(k) for k in mesh.keys())
                rho_q = mesh["density"].to("g/cm**3") if hasattr(mesh["density"], "to") else mesh["density"]
                rho_cgs = np.asarray(getattr(rho_q, "values", rho_q), dtype=float)
                n_cells = int(rho_cgs.size)

                if "mass" in mesh:
                    m_q = mesh["mass"].to("M_sun") if hasattr(mesh["mass"], "to") else mesh["mass"]
                    mass_msun = np.asarray(getattr(m_q, "values", m_q), dtype=float)
                elif "dx" in mesh:
                    dx_q = mesh["dx"].to("cm") if hasattr(mesh["dx"], "to") else mesh["dx"]
                    dx_cm = np.asarray(getattr(dx_q, "values", dx_q), dtype=float)
                    mass_msun = rho_cgs * (dx_cm ** 3) / M_SUN_G

                if "temperature" in mesh:
                    t_q = mesh["temperature"].to("K") if hasattr(mesh["temperature"], "to") else mesh["temperature"]
                    temp_k = np.asarray(getattr(t_q, "values", t_q), dtype=float)
                elif "pressure" in mesh:
                    p_q = mesh["pressure"].to("erg/cm**3") if hasattr(mesh["pressure"], "to") else mesh["pressure"]
                    p_cgs = np.asarray(getattr(p_q, "values", p_q), dtype=float)
                    with np.errstate(divide="ignore", invalid="ignore"):
                        temp_k = (p_cgs / rho_cgs) * (PROTON_MASS_G / K_B_CGS)

                if "metallicity" in mesh:
                    z_q = mesh["metallicity"]
                    z_arr = np.asarray(getattr(z_q, "values", z_q), dtype=float)

                engine_package = "osyris"
                engine_version = osyris_version or "installed"
            except Exception as exc:
                if reader_pref == "osyris" or yt_mod is None:
                    raise
                warnings.append(f"osyris fallback to yt: {exc}")
                log(warnings[-1])

        if engine_package is None and yt_mod is not None:
            yt_mod.set_log_level(50)
            if tmp_stage is not None:
                # yt resolves symlinks via Path.resolve(), so mirror without symlinks to keep output_XXXXX name.
                yt_dir = Path(tmp_stage.name) / "yt_stage" / expected_name
                yt_dir.mkdir(parents=True, exist_ok=True)
                for root_s, _, files_s in os.walk(p.resolve()):
                    rel_root = Path(root_s).relative_to(p.resolve())
                    dst_root = yt_dir / rel_root
                    dst_root.mkdir(parents=True, exist_ok=True)
                    for fname in files_s:
                        src_f = Path(root_s) / fname
                        dst_f = dst_root / fname
                        try:
                            os.link(src_f, dst_f)
                        except OSError:
                            shutil.copy2(src_f, dst_f)
                staged_info = yt_dir / info_path.name
            ds_y = yt_mod.load(str(staged_info))
            params = getattr(ds_y, "parameters", {}) or {}
            ncpu = int(params.get("ncpu", ncpu))
            ndim = int(params.get("ndim", ndim))
            levelmin = int(params.get("levelmin", levelmin))
            levelmax = int(params.get("levelmax", levelmax))
            z_y = fin(getattr(ds_y, "current_redshift", None))
            if z_y is not None:
                redshift = z_y
            if hasattr(ds_y, "domain_width"):
                try:
                    box_size_kpc = fin(ds_y.domain_width.to("kpc").value[0])
                except Exception:
                    pass
            pt_counts = getattr(ds_y, "particle_type_counts", None)
            if isinstance(pt_counts, dict):
                n_particles = int(sum(int(v) for k, v in pt_counts.items() if k != "all"))
            field_names = sorted(f"{ft}.{fn}" for ft, fn in getattr(ds_y, "field_list", []))

            ad = ds_y.all_data()
            rho_cgs = np.asarray(ad[("gas", "density")].to("g/cm**3").value, dtype=float)
            mass_msun = np.asarray(ad[("gas", "cell_mass")].to("Msun").value, dtype=float)
            if ("gas", "temperature") in ds_y.derived_field_list:
                temp_k = np.asarray(ad[("gas", "temperature")].to("K").value, dtype=float)
            elif ("gas", "pressure") in ds_y.derived_field_list:
                p_cgs = np.asarray(ad[("gas", "pressure")].to("erg/cm**3").value, dtype=float)
                with np.errstate(divide="ignore", invalid="ignore"):
                    temp_k = (p_cgs / rho_cgs) * (PROTON_MASS_G / K_B_CGS)
            if ("gas", "metallicity") in ds_y.derived_field_list:
                z_arr = np.asarray(ad[("gas", "metallicity")].value, dtype=float)
            elif ("ramses", "Metallicity") in ds_y.field_list:
                z_arr = np.asarray(ad[("ramses", "Metallicity")].value, dtype=float)

            n_cells = int(rho_cgs.size)
            engine_package = "yt"
            engine_version = yt_version or "installed"
    finally:
        if tmp_stage is not None:
            tmp_stage.cleanup()

    t_thresh = float(opt["t_hot_k"])
    nh_arr = rho_cgs / M_H_G if rho_cgs.size else np.empty(0, dtype=float)
    valid = (
        np.isfinite(nh_arr)
        & (nh_arr > 0.0)
        & np.isfinite(mass_msun)
        & (mass_msun > 0.0)
    )
    gas_mass_total_msun = (
        fin(float(np.nansum(mass_msun[np.isfinite(mass_msun) & (mass_msun >= 0.0)])))
        if mass_msun.size
        else None
    )
    median_log_nh = fin(np.median(np.log10(nh_arr[valid]))) if np.any(valid) else None

    median_log_t = None
    hot_frac = None
    cool_frac = None
    if temp_k.size == rho_cgs.size and temp_k.size > 0:
        t_valid = valid & np.isfinite(temp_k) & (temp_k > 0.0)
        if np.any(t_valid):
            median_log_t = fin(np.median(np.log10(temp_k[t_valid])))
            w_sum = float(np.sum(mass_msun[t_valid]))
            if w_sum > 0.0:
                hot_frac = fin(float(np.sum(mass_msun[t_valid][temp_k[t_valid] >= t_thresh])) / w_sum)
                cool_frac = fin(float(np.sum(mass_msun[t_valid][temp_k[t_valid] < t_thresh])) / w_sum)

    mean_metallicity = None
    if z_arr.size == mass_msun.size and z_arr.size > 0:
        z_valid = valid & np.isfinite(z_arr) & (z_arr >= 0.0)
        if np.any(z_valid):
            w_z = float(np.sum(mass_msun[z_valid]))
            if w_z > 0.0:
                mean_metallicity = fin(float(np.sum(z_arr[z_valid] * mass_msun[z_valid])) / w_z)

    box_size_mpc = fin(box_size_kpc / 1000.0) if box_size_kpc is not None else None
    log(
        f"{engine_package} {engine_version}: loaded {p.name} (nout={nout}), "
        f"z={redshift}, n_cells={n_cells}, levels={levelmin}..{levelmax}"
    )
    return {
        "engine_package": engine_package,
        "engine_version": engine_version,
        "osyris_version": osyris_version,
        "yt_version": yt_version,
        "nout": nout,
        "ncpu": ncpu,
        "ndim": ndim,
        "levelmin": levelmin,
        "levelmax": levelmax,
        "aexp": aexp,
        "redshift": redshift,
        "box_size_kpc": box_size_kpc,
        "box_size_mpc": box_size_mpc,
        "n_cells": n_cells,
        "n_particles": n_particles,
        "field_count": len(field_names),
        "field_names": field_names,
        "gas_mass_total_msun": gas_mass_total_msun,
        "median_log_nh_cm3": median_log_nh,
        "median_log_t_k": median_log_t,
        "hot_gas_fraction": hot_frac,
        "cool_gas_fraction": cool_frac,
        "mean_metallicity": mean_metallicity,
        "warnings": warnings,
    }


def _load_plot_arrays(snap_dir, opt, engine_package):
    """Load cell coordinates, masses, n_H, and T from the active upstream reader for plotting."""
    import os
    import re
    import shutil
    import tempfile
    from pathlib import Path
    import numpy as np

    p = Path(snap_dir)
    info_path = sorted(p.glob("info_*.txt"))[0]
    nout = int(re.match(r"^info_(\d+)\.txt$", info_path.name).group(1))
    M_H_G = 1.6735575e-24
    PROTON_MASS_G = 1.67262192369e-24
    K_B_CGS = 1.380649e-16

    tmp_stage = None
    try:
        expected_name = f"output_{nout:05d}"
        if p.name == expected_name:
            parent_dir = p.parent
            staged_info = info_path
        else:
            tmp_stage = tempfile.TemporaryDirectory(prefix="halosight_ramses_fig_")
            staged = Path(tmp_stage.name) / expected_name
            if engine_package == "osyris":
                try:
                    staged.symlink_to(p.resolve())
                except OSError:
                    shutil.copytree(p, staged)
            else:
                staged.mkdir(parents=True, exist_ok=True)
                for root_s, _, files_s in os.walk(p.resolve()):
                    rel_root = Path(root_s).relative_to(p.resolve())
                    dst_root = staged / rel_root
                    dst_root.mkdir(parents=True, exist_ok=True)
                    for fname in files_s:
                        src_f = Path(root_s) / fname
                        dst_f = dst_root / fname
                        try:
                            os.link(src_f, dst_f)
                        except OSError:
                            shutil.copy2(src_f, dst_f)
            parent_dir = Path(tmp_stage.name)
            staged_info = staged / info_path.name

        if engine_package == "osyris":
            import osyris

            ds = osyris.RamsesDataset(nout, path=str(parent_dir)).load(verbose=False)
            mesh = ds["mesh"]
            pos_kpc = np.column_stack([
                np.asarray(mesh["position"].x.to("kpc").values, dtype=float),
                np.asarray(mesh["position"].y.to("kpc").values, dtype=float),
                np.asarray(mesh["position"].z.to("kpc").values, dtype=float),
            ])
            rho = np.asarray(mesh["density"].to("g/cm**3").values, dtype=float)
            mass = np.asarray(mesh["mass"].to("M_sun").values, dtype=float)
            if "temperature" in mesh:
                temp = np.asarray(mesh["temperature"].to("K").values, dtype=float)
            elif "pressure" in mesh:
                pres = np.asarray(mesh["pressure"].to("erg/cm**3").values, dtype=float)
                temp = (pres / rho) * (PROTON_MASS_G / K_B_CGS)
            else:
                temp = np.empty(0, dtype=float)
            return pos_kpc, mass, rho / M_H_G, temp

        import yt

        yt.set_log_level(50)
        ds = yt.load(str(staged_info))
        ad = ds.all_data()
        pos_kpc = np.column_stack([
            np.asarray(ad[("gas", "x")].to("kpc").value, dtype=float),
            np.asarray(ad[("gas", "y")].to("kpc").value, dtype=float),
            np.asarray(ad[("gas", "z")].to("kpc").value, dtype=float),
        ])
        rho = np.asarray(ad[("gas", "density")].to("g/cm**3").value, dtype=float)
        mass = np.asarray(ad[("gas", "cell_mass")].to("Msun").value, dtype=float)
        if ("gas", "temperature") in ds.derived_field_list:
            temp = np.asarray(ad[("gas", "temperature")].to("K").value, dtype=float)
        else:
            pres = np.asarray(ad[("gas", "pressure")].to("erg/cm**3").value, dtype=float)
            temp = (pres / rho) * (PROTON_MASS_G / K_B_CGS)
        return pos_kpc, mass, rho / M_H_G, temp
    finally:
        if tmp_stage is not None:
            tmp_stage.cleanup()


def _figure(snap_dir, opt, res, png_path):
    """Plot 2D projected gas surface density and density-temperature phase diagram."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    pos_kpc, mass_msun, nh, temp = _load_plot_arrays(snap_dir, opt, res["engine_package"])
    axis = opt["projection_axis"]
    axes_idx = {"x": (1, 2, "y (kpc)", "z (kpc)"), "y": (0, 2, "x (kpc)", "z (kpc)"), "z": (0, 1, "x (kpc)", "y (kpc)")}
    ix, iy, xlabel, ylabel = axes_idx[axis]

    fig, (ax_map, ax_phase) = plt.subplots(1, 2, figsize=(10.4, 4.4), dpi=120)

    if pos_kpc.shape[0] > 0 and mass_msun.size == pos_kpc.shape[0]:
        nbins = max(8, min(48, int(round(pos_kpc.shape[0] ** (1.0 / 3.0)))))
        hist, xedges, yedges = np.histogram2d(pos_kpc[:, ix], pos_kpc[:, iy], bins=nbins, weights=mass_msun)
        dx = float(xedges[1] - xedges[0]) if len(xedges) > 1 else 1.0
        dy = float(yedges[1] - yedges[0]) if len(yedges) > 1 else 1.0
        sigma = hist / max(dx * dy, 1e-12)
        pos_sigma = np.where(sigma > 0.0, np.log10(np.maximum(sigma, 1e-30)), np.nan)
        im = ax_map.imshow(
            pos_sigma.T,
            origin="lower",
            extent=[xedges[0], xedges[-1], yedges[0], yedges[-1]],
            aspect="equal",
            cmap="viridis",
        )
        fig.colorbar(im, ax=ax_map, label=r"$\log_{10}(\Sigma_{\rm gas} / M_\odot\,\mathrm{kpc}^{-2})$")
        ax_map.set_xlabel(xlabel)
        ax_map.set_ylabel(ylabel)
        ax_map.set_title(f"RAMSES projection ({axis}-axis)")
    else:
        ax_map.text(0.5, 0.5, "No AMR gas cells", ha="center", va="center")

    if temp.size == nh.size and nh.size > 0:
        ok = np.isfinite(nh) & (nh > 0.0) & np.isfinite(temp) & (temp > 0.0)
        ax_phase.scatter(np.log10(nh[ok]), np.log10(temp[ok]), s=14, alpha=0.75, color="#1f4e78")
        ax_phase.axhline(np.log10(float(opt["t_hot_k"])), color="#d95f02", ls="--", lw=1.0, label="Hot threshold")
        ax_phase.set_xlabel(r"$\log_{10}(n_{\rm H}/\mathrm{cm}^{-3})$")
        ax_phase.set_ylabel(r"$\log_{10}(T/\mathrm{K})$")
        ax_phase.legend(frameon=False, fontsize=8)
    else:
        ax_phase.text(0.5, 0.5, f"RAMSES ({res['engine_package']})", ha="center", va="center")
    ax_phase.set_title(f"Gas phase diagram ({res['engine_package']})")

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def inspect_ramses(ctx, inputs, options):
    ctx.progress(None, "inspecting RAMSES output_XXXXX directory")
    res = compute(inputs["snapshot"], options, log=ctx.log)
    ctx.engine(
        "read RAMSES AMR output, gas & phase stats",
        res["engine_package"],
        res["engine_version"],
        module=res["engine_package"],
    )
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "engine_package", "label": "Reader"},
        {"id": "redshift", "label": "Redshift"},
        {"id": "levelmin", "label": "levelmin"},
        {"id": "levelmax", "label": "levelmax"},
        {"id": "n_cells", "label": "AMR cells"},
        {"id": "gas_mass_total_msun", "label": "Gas mass", "unit": "Msun"},
        {"id": "median_log_nh_cm3", "label": "med $\\log n_H$", "unit": "cm^-3"},
        {"id": "median_log_t_k", "label": "med $\\log T$", "unit": "K"},
    ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "RAMSES AMR summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting AMR projection and gas phase diagram")
        try:
            _figure(inputs["snapshot"], options, res, ctx.out_dir / "amr_overview.png")
            ctx.artifact("figure", "artifacts/amr_overview.png", "RAMSES AMR gas overview")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "engine_package": res["engine_package"],
        "engine_version": res["engine_version"],
        "redshift": res["redshift"],
        "n_cells": res["n_cells"],
        "gas_mass_total_msun": res["gas_mass_total_msun"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with osyris / yt directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight RAMSES lab run with osyris / yt directly.\n\n'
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
        "    print(res['engine_package'], 'z =', res['redshift'], 'cells =', res['n_cells'])\n"
    )
