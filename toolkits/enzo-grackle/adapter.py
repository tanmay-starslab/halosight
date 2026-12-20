"""Enzo / Grackle lab adapter wrapping gracklepy==1.2 (with legacy pygrackle fallback).

`gracklepy==1.2` publishes cp310-cp313 wheels on PyPI for linux-x86_64 and macOS
(x86_64, arm64) only; no Windows or linux-aarch64 wheel is published, and Cloudy
`.h5` cooling tables are not bundled inside the wheels.

`check_platform_wheel` and `compute` are self-contained (stdlib, numpy, optional h5py,
and gracklepy/pygrackle) so the exported `run.py` embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def check_platform_wheel(system_name=None, machine_name=None):
    """Return (supported, platform_key, detail) for gracklepy==1.2 PyPI binary wheels."""
    import platform

    sys_name = (system_name if system_name is not None else platform.system()).strip().lower()
    mach = (machine_name if machine_name is not None else platform.machine()).strip().lower()

    if sys_name.startswith("win") or sys_name in ("cygwin", "msys"):
        return (
            False,
            "windows",
            "gracklepy==1.2 publishes no Windows PyPI wheel "
            "(prebuilt cp310-cp313 wheels exist only for linux-x86_64 and macOS x86_64/arm64; "
            "building from sdist requires a C/C++ compiler, HDF5, and Grackle headers). "
            "Use the built-in Rust enzo-grackle solver on Windows.",
        )

    if sys_name == "linux":
        if mach in ("x86_64", "amd64"):
            return (True, "linux-x86_64", "gracklepy==1.2 wheel available (manylinux/musllinux x86_64)")
        if mach in ("aarch64", "arm64"):
            return (
                False,
                "linux-aarch64",
                "gracklepy==1.2 publishes no linux-aarch64 PyPI wheel "
                "(prebuilt cp310-cp313 wheels exist only for linux-x86_64 and macOS x86_64/arm64; "
                "building from sdist requires a C/C++ compiler, HDF5, and Grackle headers).",
            )
        return (
            False,
            f"linux-{mach or 'unknown'}",
            f"gracklepy==1.2 publishes no PyPI wheel for linux-{mach or 'unknown'} "
            "(prebuilt wheels exist only for linux-x86_64 and macOS x86_64/arm64).",
        )

    if sys_name == "darwin":
        if mach in ("x86_64", "amd64"):
            return (True, "macos-x86_64", "gracklepy==1.2 wheel available (macosx_10_14_x86_64)")
        if mach in ("arm64", "aarch64"):
            return (True, "macos-arm64", "gracklepy==1.2 wheel available (macosx_12_0_arm64)")
        return (
            False,
            f"macos-{mach or 'unknown'}",
            f"gracklepy==1.2 publishes no PyPI wheel for macOS {mach or 'unknown'} "
            "(prebuilt wheels exist only for x86_64 and arm64).",
        )

    return (
        False,
        f"{sys_name or 'unknown'}-{mach or 'unknown'}",
        f"gracklepy==1.2 publishes no PyPI wheel for {sys_name or 'unknown'}/{mach or 'unknown'} "
        "(prebuilt wheels exist only for linux-x86_64 and macOS x86_64/arm64).",
    )


def compute(inputs, opt, log=print):
    """Run primordial chemistry & cooling curves with gracklepy (or legacy pygrackle)."""
    import importlib.metadata as meta
    import math
    import os
    from pathlib import Path
    import numpy as np

    if isinstance(inputs, (str, Path)):
        p_in = Path(inputs)
        if p_in.suffix.lower() in (".h5", ".hdf5"):
            inputs_map = {"cooling_table": str(p_in)}
        else:
            inputs_map = {"param_file": str(p_in)}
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

    def sanitize_h5_filename(raw):
        trimmed = str(raw or "").strip().strip('"').strip("'")
        if not trimmed or "/" in trimmed or "\\" in trimmed or "\x00" in trimmed or ".." in trimmed:
            return None
        if trimmed in (".", "..") or trimmed.startswith("-"):
            return None
        if Path(trimmed).suffix.lower() not in (".h5", ".hdf5"):
            return None
        return trimmed

    def check_hdf5_file(path_obj):
        if not path_obj.is_file():
            raise FileNotFoundError(f"Grackle HDF5 cooling table not found: {path_obj}")
        with path_obj.open("rb") as fh:
            if fh.read(8) != b"\x89HDF\r\n\x1a\n":
                raise ValueError(
                    f"{path_obj.name} is not a valid HDF5 cooling table (missing HDF5 magic bytes)"
                )
        try:
            import h5py
        except ImportError:
            return
        try:
            with h5py.File(path_obj, "r") as h5:
                if len(h5.keys()) == 0:
                    raise ValueError(f"{path_obj.name} is an empty HDF5 cooling table")
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError(f"{path_obj.name} could not be opened as an HDF5 cooling table: {exc}") from exc

    # Parse optional Enzo .param deck
    param_cards = {}
    param_name = None
    if inputs_map.get("param_file"):
        p_param = Path(inputs_map["param_file"])
        if not p_param.is_file():
            raise FileNotFoundError(f"Enzo parameter file not found: {p_param}")
        try:
            text = p_param.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{p_param.name} must be a UTF-8 Enzo .param text file") from exc
        if not text.strip():
            raise ValueError(f"{p_param.name} is empty")
        param_name = p_param.name
        for raw_line in text.splitlines():
            line = raw_line.split("//", 1)[0].split("#", 1)[0].strip()
            if not line or "=" not in line:
                continue
            k, v = line.split("=", 1)
            key = k.strip()
            val = v.strip()
            if key and val:
                param_cards[key] = val

    redshift = float(opt.get("redshift", 2.0))
    chem_mode = int(opt.get("primordial_chemistry", 2))
    metal_cooling = bool(opt.get("metal_cooling", True))
    uv_background = bool(opt.get("uv_background", True))
    log10_nh = float(opt.get("log10_nh_cm3", -3.0))
    log10_z = float(opt.get("log10_z_solar", -1.0))
    j21_lw = float(opt.get("j21_lw", 0.0))
    n_temp = int(opt.get("n_temp", 48))
    requested_table_name = None

    if param_cards and bool(opt.get("use_param_cards", True)):
        if "CosmologyFinalRedshift" in param_cards:
            fv = fin(param_cards["CosmologyFinalRedshift"])
            if fv is not None:
                redshift = fv
        if "primordial_chemistry" in param_cards:
            fv = fin(param_cards["primordial_chemistry"])
            if fv is not None:
                chem_mode = int(fv)
        if "metal_cooling" in param_cards:
            fv = fin(param_cards["metal_cooling"])
            if fv is not None:
                metal_cooling = bool(int(fv))
        if "UVbackground" in param_cards:
            fv = fin(param_cards["UVbackground"])
            if fv is not None:
                uv_background = bool(int(fv))
        lw_raw = param_cards.get("LWbackground_intensity", param_cards.get("LW_background_J21"))
        if lw_raw is not None:
            fv = fin(lw_raw)
            if fv is not None:
                j21_lw = fv
        if "grackle_data_file" in param_cards:
            safe_card = sanitize_h5_filename(param_cards["grackle_data_file"])
            if safe_card is None:
                raise ValueError(
                    "Unsafe or invalid grackle_data_file in .param deck "
                    "(must be a bare .h5/.hdf5 filename without path separators)"
                )
            requested_table_name = safe_card

    if chem_mode not in (0, 1, 2, 3):
        raise ValueError(f"primordial_chemistry must be 0, 1, 2, or 3 (got {chem_mode})")
    if not math.isfinite(redshift) or redshift < 0.0:
        raise ValueError(f"redshift must be finite and >= 0 (got {redshift})")
    if not math.isfinite(log10_nh) or not math.isfinite(log10_z) or not math.isfinite(j21_lw) or j21_lw < 0.0:
        raise ValueError("density, metallicity, and Lyman-Werner intensity must be finite (j21_lw >= 0)")
    if n_temp < 2 or n_temp > 1024:
        raise ValueError(f"n_temp must be between 2 and 1024 (got {n_temp})")

    wheel_ok, plat_key, plat_msg = check_platform_wheel()

    # Import gracklepy first, with fallback to legacy pygrackle (explicit static imports for SAST)
    grackle_mod = None
    pkg_name = None
    try:
        import gracklepy as grackle_mod

        pkg_name = "gracklepy"
    except ImportError:
        try:
            import pygrackle as grackle_mod

            pkg_name = "pygrackle"
        except ImportError:
            pass

    if grackle_mod is None or pkg_name is None:
        if not wheel_ok:
            raise ImportError(
                f"Cannot run upstream enzo-grackle on {plat_key}: {plat_msg} "
                "Neither 'gracklepy' nor legacy 'pygrackle' is installed in the 'cgm' environment."
            )
        raise ImportError(
            f"Missing upstream package 'gracklepy' (and legacy fallback 'pygrackle') on {plat_key}. "
            "Install gracklepy==1.2 in the 'cgm' managed environment (or run: pip install gracklepy==1.2)."
        )

    chemistry_data = getattr(grackle_mod, "chemistry_data", None)
    setup_fluid_container = getattr(grackle_mod, "setup_fluid_container", None)
    if pkg_name == "gracklepy":
        if chemistry_data is None:
            from gracklepy.grackle_wrapper import chemistry_data
        if setup_fluid_container is None:
            from gracklepy.utilities.convenience import setup_fluid_container
        from gracklepy.utilities import physical_constants as phys_consts
    else:
        if chemistry_data is None:
            from pygrackle.grackle_wrapper import chemistry_data
        if setup_fluid_container is None:
            from pygrackle.utilities.convenience import setup_fluid_container
        from pygrackle.utilities import physical_constants as phys_consts
    mass_hydrogen_cgs = float(phys_consts.mass_hydrogen_cgs)
    sec_per_Myr = float(phys_consts.sec_per_Myr)

    grackle_version = None
    for dist_name in (pkg_name, "gracklepy", "pygrackle"):
        try:
            grackle_version = meta.version(dist_name)
            break
        except Exception:
            continue
    if not grackle_version:
        grackle_version = str(getattr(grackle_mod, "__version__", "installed"))

    # Resolve Cloudy .h5 cooling table: explicit input -> GRACKLE_DATA_FILE -> GRACKLE_INPUT_DATA_DIR / pkg data
    data_file = None
    if inputs_map.get("cooling_table"):
        cand_path = Path(inputs_map["cooling_table"])
        check_hdf5_file(cand_path)
        data_file = cand_path.resolve()
    else:
        target_name = requested_table_name or "CloudyData_UVB=HM2012.h5"
        env_file = os.environ.get("GRACKLE_DATA_FILE", "").strip()
        if env_file and (requested_table_name is None or Path(env_file).name == target_name):
            env_path = Path(env_file)
            if env_path.is_file():
                check_hdf5_file(env_path)
                data_file = env_path.resolve()

        if data_file is None:
            search_dirs = []
            env_dir = os.environ.get("GRACKLE_INPUT_DATA_DIR", "").strip()
            if env_dir:
                search_dirs.append(Path(env_dir))
            mod_file = getattr(grackle_mod, "__file__", None)
            if mod_file:
                pkg_dir = Path(mod_file).resolve().parent
                search_dirs.extend([
                    pkg_dir / "input",
                    pkg_dir.parent / "input",
                    pkg_dir / "data",
                ])
            for base in search_dirs:
                try:
                    base_res = base.resolve(strict=True)
                    cand = (base_res / target_name).resolve(strict=True)
                    if cand.is_relative_to(base_res) and cand.is_file():
                        check_hdf5_file(cand)
                        data_file = cand
                        break
                except OSError:
                    continue

    needs_table = bool(uv_background or metal_cooling or chem_mode == 0)
    if data_file is None and needs_table:
        target_name = requested_table_name or "CloudyData_UVB=HM2012.h5"
        raise FileNotFoundError(
            f"Missing Grackle .h5 cooling table ({target_name!r}): gracklepy PyPI wheels do not "
            "bundle Cloudy HDF5 tables. Supply the 'cooling_table' (.h5/.hdf5) input or set "
            "GRACKLE_DATA_FILE / GRACKLE_INPUT_DATA_DIR."
        )

    chem = chemistry_data()
    chem.use_grackle = 1
    chem.with_radiative_cooling = 1
    chem.primordial_chemistry = chem_mode
    chem.metal_cooling = 1 if metal_cooling else 0
    chem.UVbackground = 1 if uv_background else 0
    chem.LWbackground_intensity = j21_lw
    chem.H2_self_shielding = 3
    if data_file is not None:
        chem.grackle_data_file = str(data_file)

    chem.comoving_coordinates = 0
    chem.a_units = 1.0
    chem.a_value = 1.0 / (1.0 + redshift)
    chem.density_units = mass_hydrogen_cgs
    chem.length_units = 3.08567758e21  # 1 kpc in cm
    chem.time_units = sec_per_Myr
    chem.set_velocity_units()
    init_rc = chem.initialize()
    if init_rc is not None and int(init_rc) == 0:
        raise RuntimeError(f"{pkg_name} chemistry_data.initialize() returned 0")

    nh_ref = 10.0 ** max(-6.0, min(8.0, log10_nh))
    z_solar = 10.0 ** log10_z if (metal_cooling and log10_z > -5.9) else 0.0
    solar_z_frac = float(getattr(chem, "SolarMetalFractionByMass", 0.01295))
    h_frac = fin(getattr(chem, "HydrogenFractionByMass", 0.76))
    if h_frac is None or h_frac <= 0.0:
        h_frac = 0.76

    temp_grid = np.logspace(1.0, 8.0, n_temp)
    fc = setup_fluid_container(
        chem,
        density=np.full_like(temp_grid, nh_ref * mass_hydrogen_cgs / h_frac),
        temperature=temp_grid,
        metal_mass_fraction=z_solar * solar_z_frac,
        converge=True,
    )
    fc.calculate_cooling_time()
    fc.calculate_temperature()
    fc.calculate_mean_molecular_weight()

    t_cool_arr = np.asarray(fc["cooling_time"], dtype=float) * float(chem.time_units) / sec_per_Myr
    mu_arr = np.asarray(fc["mean_molecular_weight"], dtype=float)

    if data_file is not None:
        data_name = data_file.name
    else:
        raw_data_file = getattr(chem, "grackle_data_file", None)
        if isinstance(raw_data_file, (bytes, bytearray)):
            raw_data_str = bytes(raw_data_file).decode("utf-8", errors="replace").strip()
        elif raw_data_file is None:
            raw_data_str = ""
        else:
            raw_data_str = str(raw_data_file).strip()
        data_name = (Path(raw_data_str).name or None) if raw_data_str else None
    idx_1e4 = int(np.argmin(np.abs(np.log10(temp_grid) - 4.0)))
    finite_tcool = np.abs(t_cool_arr[np.isfinite(t_cool_arr)])
    finite_mu = mu_arr[np.isfinite(mu_arr)]

    log(
        f"{pkg_name} {grackle_version} ({plat_key}): initialized chem={chem_mode}, "
        f"UVB={int(uv_background)}, Z_cool={int(metal_cooling)}, table={data_name}"
    )

    return {
        "package": pkg_name,
        "grackle_version": grackle_version,
        "platform": plat_key,
        "wheel_platform_supported": wheel_ok,
        "primordial_chemistry": int(chem.primordial_chemistry),
        "metal_cooling": bool(chem.metal_cooling),
        "uv_background": bool(chem.UVbackground),
        "redshift": redshift,
        "log10_nh_cm3": log10_nh,
        "log10_z_solar": log10_z,
        "j21_lw": float(getattr(chem, "LWbackground_intensity", j21_lw)),
        "grackle_initialized": True,
        "grackle_data_file": data_name,
        "param_file": param_name,
        "median_mu": fin(float(np.median(finite_mu))) if finite_mu.size else None,
        "min_cooling_time_myr": fin(float(np.min(finite_tcool))) if finite_tcool.size else None,
        "t_cool_at_1e4k_myr": fin(float(abs(t_cool_arr[idx_1e4]))),
        "cooling_curve": [
            {
                "temperature_k": fin(float(temp_grid[i])),
                "cooling_time_myr": fin(float(t_cool_arr[i])),
                "mu": fin(float(mu_arr[i])),
            }
            for i in range(len(temp_grid))
        ],
    }


def _figure(res, png_path):
    """Plot |t_cool| (Myr) and mean molecular weight mu vs T (K)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    pts = res.get("cooling_curve") or []
    temps = [p["temperature_k"] for p in pts if p.get("temperature_k") and p.get("cooling_time_myr") is not None]
    tcool = [abs(p["cooling_time_myr"]) for p in pts if p.get("temperature_k") and p.get("cooling_time_myr") is not None]
    mu_vals = [p["mu"] for p in pts if p.get("temperature_k") and p.get("mu") is not None]

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(6.4, 5.4), dpi=120, sharex=True)
    if temps:
        ax1.loglog(temps, [max(v, 1e-12) for v in tcool], color="#1f4e78", lw=1.8)
    ax1.set_ylabel(r"$|t_{\rm cool}|$ (Myr)")
    ax1.set_title(
        f"Grackle cooling curve ({res['package']} {res['grackle_version']}, "
        f"z={res['redshift']:.2f}, log n_H={res['log10_nh_cm3']:.1f})"
    )

    if len(mu_vals) == len(temps) and temps:
        ax2.semilogx(temps, mu_vals, color="#d95f02", lw=1.6)
    ax2.set_xlabel(r"Temperature $T$ (K)")
    ax2.set_ylabel(r"Mean molecular weight $\mu$")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_cooling(ctx, inputs, options):
    ctx.progress(None, "checking gracklepy/pygrackle environment and cooling table")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine(
        "primordial chemistry & radiative cooling",
        res["package"],
        res["grackle_version"],
        module=res["package"],
    )
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "package", "label": "Package"},
        {"id": "redshift", "label": "Redshift"},
        {"id": "primordial_chemistry", "label": "Chem mode"},
        {"id": "grackle_data_file", "label": "Cooling table"},
        {"id": "median_mu", "label": "Median $\\mu$"},
        {"id": "min_cooling_time_myr", "label": "Min $|t_{\\rm cool}|$", "unit": "Myr"},
        {"id": "t_cool_at_1e4k_myr", "label": "$|t_{\\rm cool}|(10^4\\,\\mathrm{K})$", "unit": "Myr"},
    ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "Grackle cooling summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting cooling time and mu")
        try:
            _figure(res, ctx.out_dir / "cooling.png")
            ctx.artifact("figure", "artifacts/cooling.png", "Grackle cooling curve")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "package": res["package"],
        "grackle_version": res["grackle_version"],
        "grackle_data_file": res["grackle_data_file"],
        "median_mu": res["median_mu"],
        "min_cooling_time_myr": res["min_cooling_time_myr"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with gracklepy/pygrackle directly."""
    wheel_src = inspect.getsource(check_platform_wheel)
    compute_src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Enzo / Grackle lab run with gracklepy/pygrackle directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{wheel_src}\n\n\n"
        f"{compute_src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('package =', res['package'], 'min |t_cool| =', res['min_cooling_time_myr'], 'Myr')\n"
    )
