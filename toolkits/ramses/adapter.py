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
    XH_DEFAULT = 0.76  # Primordial X_H fallback (matches scripts/hdf5_mmap_bridge.py)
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
    nh_arr = np.empty(0, dtype=float)
    xh_arr = np.empty(0, dtype=float)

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
                nh_arr = np.empty(0, dtype=float)
                xh_arr = np.empty(0, dtype=float)
                for nh_key in ("H_nuclei_density", "n_H", "nH"):
                    if nh_key in mesh:
                        nh_q = mesh[nh_key].to("1/cm**3") if hasattr(mesh[nh_key], "to") else mesh[nh_key]
                        nh_arr = np.asarray(getattr(nh_q, "values", nh_q), dtype=float)
                        break
                if nh_arr.size != rho_cgs.size:
                    for xh_key in ("H_fraction", "H_mass_fraction", "hydrogen", "X_H", "xH"):
                        if xh_key in mesh:
                            xh_q = mesh[xh_key]
                            xh_arr = np.asarray(getattr(xh_q, "values", xh_q), dtype=float)
                            break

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
            nh_arr = np.empty(0, dtype=float)
            xh_arr = np.empty(0, dtype=float)
            if ("gas", "H_nuclei_density") in ds_y.derived_field_list:
                nh_arr = np.asarray(ad[("gas", "H_nuclei_density")].to("1/cm**3").value, dtype=float)
            elif (
                ("gas", "HI_number_density") in ds_y.derived_field_list
                and ("gas", "HII_number_density") in ds_y.derived_field_list
            ):
                nh_arr = (
                    np.asarray(ad[("gas", "HI_number_density")].to("1/cm**3").value, dtype=float)
                    + np.asarray(ad[("gas", "HII_number_density")].to("1/cm**3").value, dtype=float)
                )
            else:
                for xh_field in (
                    ("gas", "H_mass_fraction"),
                    ("gas", "H_fraction"),
                    ("ramses", "H_fraction"),
                    ("ramses", "xH"),
                ):
                    if xh_field in ds_y.derived_field_list or xh_field in ds_y.field_list:
                        xh_arr = np.asarray(ad[xh_field].value, dtype=float)
                        break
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
    if nh_arr.size != rho_cgs.size or nh_arr.size == 0:
        if xh_arr.size == rho_cgs.size and xh_arr.size > 0:
            xh_eff = np.where(np.isfinite(xh_arr) & (xh_arr > 0.1) & (xh_arr <= 1.0), xh_arr, XH_DEFAULT)
        else:
            xh_eff = XH_DEFAULT
        nh_arr = (rho_cgs * xh_eff / PROTON_MASS_G) if rho_cgs.size else np.empty(0, dtype=float)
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


_KPC_CM = 3.085677581491367e21
_M_SUN_G = 1.98847e33
_PROTON_MASS_G = 1.67262192369e-24
_XH_DEFAULT = 0.76
_K_B_CGS = 1.380649e-16


def _compute_nh(rho_cgs, nh_arr, xh_arr):
    """Derive hydrogen number density from reader abundance or primordial X_H = 0.76 fallback."""
    import numpy as np

    if nh_arr.size == rho_cgs.size and nh_arr.size > 0:
        return nh_arr
    if xh_arr.size == rho_cgs.size and xh_arr.size > 0:
        xh_eff = np.where(np.isfinite(xh_arr) & (xh_arr > 0.1) & (xh_arr <= 1.0), xh_arr, _XH_DEFAULT)
    else:
        xh_eff = _XH_DEFAULT
    return (rho_cgs * xh_eff / _PROTON_MASS_G) if rho_cgs.size else np.empty(0, dtype=float)


def _load_plot_arrays(snap_dir, opt, engine_package):
    """Load cell coordinates, widths, masses, n_H, T, and domain bounds for plotting."""
    import os
    import re
    import shutil
    import tempfile
    from pathlib import Path
    import numpy as np

    p = Path(snap_dir)
    info_path = sorted(p.glob("info_*.txt"))[0]
    nout = int(re.match(r"^info_(\d+)\.txt$", info_path.name).group(1))

    info_meta = {}
    for line in info_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            info_meta[k.strip()] = v.strip()

    domain_bounds_kpc = None
    try:
        boxlen = float(info_meta.get("boxlen", 1.0))
        unit_l = float(info_meta["unit_l"])
        if boxlen > 0.0 and unit_l > 0.0:
            box_kpc = boxlen * unit_l / _KPC_CM
            domain_bounds_kpc = ((0.0, box_kpc), (0.0, box_kpc), (0.0, box_kpc))
    except Exception:
        domain_bounds_kpc = None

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

        nh_arr = np.empty(0, dtype=float)
        xh_arr = np.empty(0, dtype=float)

        if engine_package == "osyris":
            import osyris

            ds = osyris.RamsesDataset(nout, path=str(parent_dir)).load(verbose=False)
            meta_o = getattr(ds, "meta", {}) or {}
            try:
                bl_o = float(meta_o.get("boxlen", 1.0) or 1.0)
                ul_o = float(meta_o["unit_l"])
                if bl_o > 0.0 and ul_o > 0.0:
                    box_kpc = bl_o * ul_o / _KPC_CM
                    domain_bounds_kpc = ((0.0, box_kpc), (0.0, box_kpc), (0.0, box_kpc))
            except Exception:
                pass

            mesh = ds["mesh"]
            pos_kpc = np.column_stack([
                np.asarray(mesh["position"].x.to("kpc").values, dtype=float),
                np.asarray(mesh["position"].y.to("kpc").values, dtype=float),
                np.asarray(mesh["position"].z.to("kpc").values, dtype=float),
            ])
            rho = np.asarray(mesh["density"].to("g/cm**3").values, dtype=float)
            if "dx" in mesh:
                dx_kpc_q = mesh["dx"].to("kpc") if hasattr(mesh["dx"], "to") else mesh["dx"]
                dx_kpc = np.asarray(getattr(dx_kpc_q, "values", dx_kpc_q), dtype=float)
            else:
                dx_kpc = np.empty(0, dtype=float)

            if "mass" in mesh:
                m_q = mesh["mass"].to("M_sun") if hasattr(mesh["mass"], "to") else mesh["mass"]
                mass = np.asarray(getattr(m_q, "values", m_q), dtype=float)
            elif "dx" in mesh:
                dx_q = mesh["dx"].to("cm") if hasattr(mesh["dx"], "to") else mesh["dx"]
                dx_cm = np.asarray(getattr(dx_q, "values", dx_q), dtype=float)
                mass = rho * (dx_cm ** 3) / _M_SUN_G
            else:
                mass = np.empty(0, dtype=float)

            for nh_key in ("H_nuclei_density", "n_H", "nH"):
                if nh_key in mesh:
                    nh_q = mesh[nh_key].to("1/cm**3") if hasattr(mesh[nh_key], "to") else mesh[nh_key]
                    nh_arr = np.asarray(getattr(nh_q, "values", nh_q), dtype=float)
                    break
            if nh_arr.size != rho.size:
                for xh_key in ("H_fraction", "H_mass_fraction", "hydrogen", "X_H", "xH"):
                    if xh_key in mesh:
                        xh_q = mesh[xh_key]
                        xh_arr = np.asarray(getattr(xh_q, "values", xh_q), dtype=float)
                        break

            if "temperature" in mesh:
                t_q = mesh["temperature"].to("K") if hasattr(mesh["temperature"], "to") else mesh["temperature"]
                temp = np.asarray(getattr(t_q, "values", t_q), dtype=float)
            elif "pressure" in mesh:
                p_q = mesh["pressure"].to("erg/cm**3") if hasattr(mesh["pressure"], "to") else mesh["pressure"]
                pres = np.asarray(getattr(p_q, "values", p_q), dtype=float)
                with np.errstate(divide="ignore", invalid="ignore"):
                    temp = (pres / rho) * (_PROTON_MASS_G / _K_B_CGS)
            else:
                temp = np.empty(0, dtype=float)
            return pos_kpc, dx_kpc, mass, _compute_nh(rho, nh_arr, xh_arr), temp, domain_bounds_kpc

        import yt

        yt.set_log_level(50)
        ds = yt.load(str(staged_info))
        if hasattr(ds, "domain_left_edge") and hasattr(ds, "domain_right_edge"):
            try:
                left = np.asarray(ds.domain_left_edge.to("kpc").value, dtype=float)
                right = np.asarray(ds.domain_right_edge.to("kpc").value, dtype=float)
                if left.size == 3 and right.size == 3:
                    domain_bounds_kpc = tuple((float(l_val), float(r_val)) for l_val, r_val in zip(left, right))
            except Exception:
                pass
        ad = ds.all_data()
        pos_kpc = np.column_stack([
            np.asarray(ad[("gas", "x")].to("kpc").value, dtype=float),
            np.asarray(ad[("gas", "y")].to("kpc").value, dtype=float),
            np.asarray(ad[("gas", "z")].to("kpc").value, dtype=float),
        ])
        dx_kpc = (
            np.asarray(ad[("gas", "dx")].to("kpc").value, dtype=float)
            if ("gas", "dx") in ds.derived_field_list
            else np.empty(0, dtype=float)
        )
        rho = np.asarray(ad[("gas", "density")].to("g/cm**3").value, dtype=float)
        if ("gas", "cell_mass") in ds.derived_field_list:
            mass = np.asarray(ad[("gas", "cell_mass")].to("Msun").value, dtype=float)
        elif ("gas", "dx") in ds.derived_field_list:
            dx_cm = np.asarray(ad[("gas", "dx")].to("cm").value, dtype=float)
            mass = rho * (dx_cm ** 3) / _M_SUN_G
        else:
            mass = np.empty(0, dtype=float)

        if ("gas", "H_nuclei_density") in ds.derived_field_list:
            nh_arr = np.asarray(ad[("gas", "H_nuclei_density")].to("1/cm**3").value, dtype=float)
        elif (
            ("gas", "HI_number_density") in ds.derived_field_list
            and ("gas", "HII_number_density") in ds.derived_field_list
        ):
            nh_arr = (
                np.asarray(ad[("gas", "HI_number_density")].to("1/cm**3").value, dtype=float)
                + np.asarray(ad[("gas", "HII_number_density")].to("1/cm**3").value, dtype=float)
            )
        else:
            for xh_field in (
                ("gas", "H_mass_fraction"),
                ("gas", "H_fraction"),
                ("ramses", "H_fraction"),
                ("ramses", "xH"),
            ):
                if xh_field in ds.derived_field_list or xh_field in ds.field_list:
                    xh_arr = np.asarray(ad[xh_field].value, dtype=float)
                    break

        if ("gas", "temperature") in ds.derived_field_list:
            temp = np.asarray(ad[("gas", "temperature")].to("K").value, dtype=float)
        elif ("gas", "pressure") in ds.derived_field_list:
            pres = np.asarray(ad[("gas", "pressure")].to("erg/cm**3").value, dtype=float)
            with np.errstate(divide="ignore", invalid="ignore"):
                temp = (pres / rho) * (_PROTON_MASS_G / _K_B_CGS)
        else:
            temp = np.empty(0, dtype=float)
        return pos_kpc, dx_kpc, mass, _compute_nh(rho, nh_arr, xh_arr), temp, domain_bounds_kpc
    finally:
        if tmp_stage is not None:
            tmp_stage.cleanup()


def _project_surface_density(pos_kpc, dx_kpc, mass_msun, ix, iy, domain_bounds_kpc=None):
    """Project cell masses onto a 2D surface-density grid using cell-edge bounds and AMR footprints."""
    import numpy as np

    has_dx = dx_kpc is not None and len(dx_kpc) == pos_kpc.shape[0]
    ok = (
        np.isfinite(pos_kpc[:, ix])
        & np.isfinite(pos_kpc[:, iy])
        & np.isfinite(mass_msun)
        & (mass_msun >= 0.0)
    )
    if has_dx:
        dx_arr = np.asarray(dx_kpc, dtype=float)
        ok = ok & np.isfinite(dx_arr) & (dx_arr > 0.0)
        dx = dx_arr[ok]
    else:
        dx = np.empty(0, dtype=float)

    x = np.asarray(pos_kpc[ok, ix], dtype=float)
    y = np.asarray(pos_kpc[ok, iy], dtype=float)
    m = np.asarray(mass_msun[ok], dtype=float)
    if x.size == 0:
        return None, None, None

    if has_dx:
        cx_min = float(np.min(x - 0.5 * dx))
        cx_max = float(np.max(x + 0.5 * dx))
        cy_min = float(np.min(y - 0.5 * dx))
        cy_max = float(np.max(y + 0.5 * dx))
    elif domain_bounds_kpc is not None:
        cx_min, cx_max = domain_bounds_kpc[ix]
        cy_min, cy_max = domain_bounds_kpc[iy]
    else:
        cx_min, cx_max = float(np.min(x)), float(np.max(x))
        cy_min, cy_max = float(np.min(y)), float(np.max(y))

    if domain_bounds_kpc is not None:
        d_xmin, d_xmax = domain_bounds_kpc[ix]
        d_ymin, d_ymax = domain_bounds_kpc[iy]
        xmin, xmax = min(float(d_xmin), cx_min), max(float(d_xmax), cx_max)
        ymin, ymax = min(float(d_ymin), cy_min), max(float(d_ymax), cy_max)
    else:
        xmin, xmax = cx_min, cx_max
        ymin, ymax = cy_min, cy_max

    if xmax <= xmin:
        xmax = xmin + 1.0
    if ymax <= ymin:
        ymax = ymin + 1.0

    if has_dx:
        min_dx = float(np.min(dx))
        nx = max(8, min(64, int(round((xmax - xmin) / min_dx))))
        ny = max(8, min(64, int(round((ymax - ymin) / min_dx))))
        xedges = np.linspace(xmin, xmax, nx + 1)
        yedges = np.linspace(ymin, ymax, ny + 1)
        hist = np.zeros((nx, ny), dtype=float)
        chunk = 8192
        for start in range(0, x.size, chunk):
            sl = slice(start, start + chunk)
            xs, ys, dxs, ms = x[sl], y[sl], dx[sl], m[sl]
            half = 0.5 * dxs[:, None]
            wx = np.maximum(
                0.0,
                np.minimum(xs[:, None] + half, xedges[1:][None, :])
                - np.maximum(xs[:, None] - half, xedges[:-1][None, :]),
            ) / dxs[:, None]
            wy = np.maximum(
                0.0,
                np.minimum(ys[:, None] + half, yedges[1:][None, :])
                - np.maximum(ys[:, None] - half, yedges[:-1][None, :]),
            ) / dxs[:, None]
            hist += (wx * ms[:, None]).T @ wy
    else:
        nbins = max(8, min(48, int(round(x.size ** (1.0 / 3.0)))))
        hist, xedges, yedges = np.histogram2d(
            x, y, bins=nbins, range=[[xmin, xmax], [ymin, ymax]], weights=m
        )

    px = float(xedges[1] - xedges[0]) if len(xedges) > 1 else 1.0
    py = float(yedges[1] - yedges[0]) if len(yedges) > 1 else 1.0
    sigma = hist / max(px * py, 1e-12)
    return sigma, xedges, yedges


def _figure(snap_dir, opt, res, png_path):
    """Plot 2D projected gas surface density and density-temperature phase diagram."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    pos_kpc, dx_kpc, mass_msun, nh, temp, domain_bounds_kpc = _load_plot_arrays(
        snap_dir, opt, res["engine_package"]
    )
    axis = opt["projection_axis"]
    axes_idx = {"x": (1, 2, "y (kpc)", "z (kpc)"), "y": (0, 2, "x (kpc)", "z (kpc)"), "z": (0, 1, "x (kpc)", "y (kpc)")}
    ix, iy, xlabel, ylabel = axes_idx[axis]

    fig, (ax_map, ax_phase) = plt.subplots(1, 2, figsize=(10.4, 4.4), dpi=120)

    sigma = None
    if pos_kpc.shape[0] > 0 and mass_msun.size == pos_kpc.shape[0]:
        sigma, xedges, yedges = _project_surface_density(
            pos_kpc, dx_kpc, mass_msun, ix, iy, domain_bounds_kpc=domain_bounds_kpc
        )
    if sigma is not None:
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
