"""SMART lab adapter: strict preflight and panchromatic RT-SED MCMC via ch-var/SMART.

`compute` uses only Python stdlib (plus static `import SMART` / `import smart` when
installed) and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream ch-var/SMART radiative-transfer SED fitting, or fail honestly."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    import shutil
    import stat
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs smart, not installed. Official install: no PyPI package or setup.py — "
        "download and extract `SMART_v1.0.7z` (Linux/Windows) or `SMART_v1.0_mac.7z` (macOS) "
        "from https://github.com/ch-var/SMART (developed in Python 3.10 / Anaconda with "
        "`emcee`, `astropy`, and `getdist`, plus precomputed model `.npz` libraries and "
        "`assets/SMART_User_Manual.pdf`), and add the extracted `SMART_v1.0` folder to `PYTHONPATH`. "
        "Docs: https://github.com/ch-var/SMART"
    )

    redshift = float(opt.get("redshift", 2.4))
    host_geometry = str(opt.get("host_geometry", "sph")).strip().lower()
    agn_model = str(opt.get("agn_model", "CYGNUS")).strip()
    raw_agn_type = opt.get("agn_type", 1)
    if isinstance(raw_agn_type, bool) or (
        isinstance(raw_agn_type, float) and not raw_agn_type.is_integer()
    ):
        raise ValueError("agn_type must be 1 (Type 1 AGN) or 2 (Type 2 AGN)")
    try:
        agn_type = int(raw_agn_type)
    except (TypeError, ValueError) as exc:
        raise ValueError("agn_type must be 1 (Type 1 AGN) or 2 (Type 2 AGN)") from exc
    raw_walkers = opt.get("n_walkers", 128)
    if isinstance(raw_walkers, bool) or (
        isinstance(raw_walkers, float) and not raw_walkers.is_integer()
    ):
        raise ValueError("n_walkers must be >= 32, <= 512, and a multiple of 32")
    n_walkers = int(raw_walkers)
    seed = int(opt.get("seed", 42))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()

    if not math.isfinite(redshift) or not (0.0 <= redshift <= 15.0):
        raise ValueError("redshift must be finite and in [0, 15]")
    if host_geometry not in ("sph", "disc"):
        raise ValueError(f"Unsupported host_geometry {host_geometry!r}; expected 'sph' or 'disc'")
    if agn_model not in ("CYGNUS", "Fritz", "SKIRTOR", "Siebenmorgen"):
        raise ValueError(f"Unsupported agn_model {agn_model!r}")
    if agn_type not in (1, 2):
        raise ValueError(f"Unsupported agn_type {agn_type!r}; expected 1 (Type 1) or 2 (Type 2)")
    if n_walkers < 32 or n_walkers > 512 or n_walkers % 32 != 0:
        raise ValueError("n_walkers must be >= 32, <= 512, and a multiple of 32")
    if not (0 <= seed <= 2_147_483_647):
        raise ValueError("seed must be in [0, 2147483647]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    smart_mod = None
    quiet = io.StringIO()
    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        try:
            import SMART as smart_mod
        except ImportError:
            try:
                import smart as smart_mod
            except ImportError as exc:
                raise RuntimeError(install_msg) from exc

    smart_version = None
    for dist_name in ("SMART", "smart"):
        try:
            smart_version = meta.version(dist_name)
            break
        except Exception:
            pass
    if not smart_version:
        smart_version = str(getattr(smart_mod, "__version__", "1.0"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"photometry": str(inputs)}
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

    def _confine_and_read(raw_path, allowed_exts, max_bytes, label):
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

        if open_target.suffix.lower() not in allowed_exts:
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
        if len(raw_bytes) > max_bytes:
            raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        return open_target.name, raw_bytes.decode("utf-8")

    phot_raw = inputs_map.get("photometry")
    if phot_raw is None or not str(phot_raw).strip():
        raise ValueError(
            "SMART requires an uploaded broadband photometry table "
            "(columns: wave_um, flux_ujy, err_ujy; or native SMART format: micron, Jy, Jy, quality, source)"
        )

    phot_source, phot_text = _confine_and_read(
        phot_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "SMART photometry table"
    )
    sep = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}[delim_opt]
    phot_rows = []
    for raw_line in phot_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [c.strip() for c in line.split(",")] if (delim_opt == "auto" and "," in line) else line.split(sep)
        if len(parts) < 3:
            continue
        try:
            wave_um = float(parts[0])
            flx = float(parts[1])
            err = float(parts[2])
        except ValueError:
            continue
        if not (math.isfinite(wave_um) and wave_um > 0.0 and math.isfinite(flx) and math.isfinite(err) and err > 0.0):
            continue
        if len(parts) >= 5:
            # Native SMART object table: (micron, Jy, Jy, quality, source)
            try:
                qual = int(parts[3])
            except ValueError:
                qual = 0
            src_tag = parts[4] or "OBS"
            flux_jy, err_jy = flx, err
        else:
            # Standard 3-column HaloSight table: (wave_um, flux_ujy, err_ujy)
            qual = 0
            src_tag = "OBS"
            flux_jy, err_jy = flx * 1.0e-6, err * 1.0e-6
        phot_rows.append(
            {
                "wave_um": wave_um,
                "flux_jy": flux_jy,
                "err_jy": err_jy,
                "quality": qual,
                "source": src_tag,
            }
        )
    if not phot_rows:
        raise ValueError(
            f"Photometry table {phot_source!r} yielded zero valid "
            "(wave_um, flux_ujy, err_ujy) rows"
        )

    smart_fn = getattr(smart_mod, "SMART", None)
    if not callable(smart_fn):
        raise RuntimeError(
            "SMART module is installed, but `SMART.SMART(flag_select, ...)` entrypoint was not found. "
            "Docs: https://github.com/ch-var/SMART"
        )

    import numpy as np

    np.random.seed(seed)
    smart_home = Path(getattr(smart_mod, "__file__", ".")).resolve().parent

    best_fit = {}
    min_chi2 = None
    plot_png_bytes = None
    with tempfile.TemporaryDirectory(prefix="cgs-smart-lab-") as tmp:
        tmp_dir = Path(tmp)
        for asset in (
            "SMART_code",
            "AGN_models",
            "disc_models_1",
            "spheroid_models_5",
            "starburst_models0",
            "polar_dust_lib1.npz",
            "bc2003_lr_m42_salp_ssp.4color",
        ):
            src_asset = smart_home / asset
            dst_asset = tmp_dir / asset
            if src_asset.exists() and not dst_asset.exists():
                try:
                    os.symlink(src_asset, dst_asset)
                except OSError:
                    if src_asset.is_dir():
                        shutil.copytree(src_asset, dst_asset)
                    else:
                        shutil.copy2(src_asset, dst_asset)

        (tmp_dir / "objects_list.txt").write_text(
            "name                redshift        flag    AGN_type\n"
            f"target              {redshift:.8f}      1001    {agn_type}\n",
            encoding="utf-8",
        )
        obj_dir = tmp_dir / "objects"
        obj_dir.mkdir(parents=True, exist_ok=True)
        lines = ["      micron     Jy          Jy          quality source"]
        for row in phot_rows:
            lines.append(
                f"  {row['wave_um']:12.6g} {row['flux_jy']:12.6g} {row['err_jy']:12.6g} "
                f"{row['quality']:4d} {row['source']}"
            )
        (obj_dir / "target.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")

        log(
            f"Running SMART.SMART ({smart_version}) at z={redshift:.3f}, "
            f"host={host_geometry}, AGN={agn_model} (type {agn_type})"
        )
        prev_cwd = os.getcwd()
        try:
            os.chdir(tmp_dir)
            smart_fn(
                "1001",
                data_file="objects",
                host_geometry=host_geometry,
                AGN_model=agn_model,
                walkers=n_walkers,
                run_name="S",
                num_of_runs=1,
                samples_plot="no",
                rel_residual_plot="no",
            )
        finally:
            os.chdir(prev_cwd)

        pars_path = tmp_dir / "objects_results" / "target_S1_pars.txt"
        if not pars_path.is_file():
            raise RuntimeError(
                "SMART.SMART completed, but did not produce `objects_results/target_S1_pars.txt` "
                "(verify SMART model libraries `AGN_models`, `disc_models_1`, `spheroid_models_5`, "
                "and `starburst_models0`). Docs: https://github.com/ch-var/SMART"
            )
        for line in pars_path.read_text(encoding="utf-8").splitlines():
            if ":" not in line:
                continue
            key_raw, val_raw = line.split(":", 1)
            key = key_raw.strip()
            vals = val_raw.strip().split()
            if not key or not vals:
                continue
            if key == "Min_chi_squared":
                min_chi2 = fin(vals[0])
                continue
            med = fin(vals[0])
            if med is not None:
                best_fit[key] = {
                    "median": med,
                    "err_minus": fin(vals[1]) if len(vals) > 1 else None,
                    "err_plus": fin(vals[2]) if len(vals) > 2 else None,
                }

        if not best_fit:
            raise RuntimeError(
                f"SMART output {pars_path.name!r} contained no fitted parameters"
            )
        sed_png = tmp_dir / "objects_results" / "target_S1.png"
        if sed_png.is_file():
            plot_png_bytes = sed_png.read_bytes()

    if _plot_data is not None and plot_png_bytes is not None:
        _plot_data["png_bytes"] = plot_png_bytes

    return {
        "toolkit": "smart",
        "smart_version": smart_version,
        "photometry_source": phot_source,
        "n_photometry_bands": len(phot_rows),
        "redshift": redshift,
        "host_geometry": host_geometry,
        "agn_model": agn_model,
        "agn_type": agn_type,
        "n_walkers": n_walkers,
        "min_chi_squared": min_chi2,
        "best_fit": best_fit,
    }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_smart(ctx, inputs, options):
    ctx.progress(None, "checking and running SMART radiative-transfer SED fitter")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("radiative-transfer SED fitting", "smart", res["smart_version"], module="SMART")
    ctx.progress(0.75, "writing results")

    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["SMART version", res["smart_version"]],
        ["Photometry source", res["photometry_source"]],
        ["Photometry bands", res["n_photometry_bands"]],
        ["Redshift z", res["redshift"]],
        ["Host geometry", res["host_geometry"]],
        ["AGN model", res["agn_model"]],
        ["AGN type", res["agn_type"]],
        ["MCMC walkers", res["n_walkers"]],
        ["Min chi-squared", res["min_chi_squared"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "SMART execution summary")

    pcols = [
        {"id": "parameter", "label": "Parameter"},
        {"id": "median", "label": "Median"},
        {"id": "err_minus", "label": "-1 sigma"},
        {"id": "err_plus", "label": "+1 sigma"},
    ]
    prows = [
        [k, v["median"], v["err_minus"], v["err_plus"]]
        for k, v in res["best_fit"].items()
    ]
    rel = ctx.write_json("params.json", _table(pcols, prows))
    ctx.artifact("table", rel, "SMART MCMC parameter posteriors")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True) and plot_data and plot_data.get("png_bytes"):
        ctx.progress(0.9, "saving SMART SED figure")
        (ctx.out_dir / "smart.png").write_bytes(plot_data["png_bytes"])
        ctx.artifact("figure", "artifacts/smart.png", "SMART best-fit RT SED")

    ctx.progress(1.0, "done")
    return {
        "smart_version": res["smart_version"],
        "redshift": res["redshift"],
        "n_params": len(res["best_fit"]),
        "min_chi_squared": res["min_chi_squared"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with SMART directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight SMART lab run directly.\n\n'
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
        "    print('smart ok:', len(res['best_fit']), 'params')\n"
    )
