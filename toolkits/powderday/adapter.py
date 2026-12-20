"""Powderday lab adapter: strict preflight and 3D dust radiative transfer via powderday.

`compute` uses only Python stdlib (plus static `import powderday` / `import hyperion.model`
when installed) and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream Powderday / Hyperion 3D dust RT, or fail honestly when missing."""
    import ast
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    import shutil
    import stat
    import subprocess
    import sys
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs powderday, not installed. Official install: install Hyperion first "
        "(`conda install -c conda-forge hyperion hyperion-dust python-fsps` with Fortran/MPI/HDF5 "
        "and `SPS_HOME`), then `pip install git+https://github.com/dnarayanan/powderday.git` "
        "(upstream setup.py raises an error unless `hyperion` is already installed). "
        "Docs: https://powderday.readthedocs.io/"
    )

    suite = str(opt.get("snapshot_suite", "fire2")).strip().lower()
    if suite not in ("fire2", "illustris_tng", "gizmo_simba", "custom"):
        raise ValueError(f"Unsupported snapshot_suite {suite!r}")
    dust_file_map = {
        "draine_mw_rv31": "d03_3.1_6.0_A.hdf5",
        "draine_mw_rv40": "d03_4.0_4.0_A.hdf5",
        "draine_mw_rv55": "d03_5.5_3.0_A.hdf5",
    }
    dust_law = str(opt.get("dust_law", "draine_mw_rv31")).strip().lower()
    if dust_law not in dust_file_map:
        raise ValueError(
            f"Unsupported dust_law {dust_law!r}; expected one of {tuple(dust_file_map)}"
        )

    dtm = float(opt.get("dust_to_metals_ratio", 0.4))
    incl = float(opt.get("inclination_deg", 45.0))
    redshift = float(opt.get("redshift", 0.0))
    n_photons = int(opt.get("n_photons", 10000))

    for pname, val in (
        ("dust_to_metals_ratio", dtm),
        ("inclination_deg", incl),
        ("redshift", redshift),
    ):
        if not math.isfinite(val):
            raise ValueError(f"powderday parameter {pname!r} must be finite")

    if not (0.05 <= dtm <= 0.7):
        raise ValueError("dust_to_metals_ratio must be in [0.05, 0.7]")
    if not (0.0 <= incl <= 90.0):
        raise ValueError("inclination_deg must be in [0, 90]")
    if not (0.0 <= redshift <= 10.0):
        raise ValueError("redshift must be in [0, 10]")
    if not (1000 <= n_photons <= 10_000_000):
        raise ValueError("n_photons must be in [1000, 10000000]")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import powderday
    except ImportError as exc:
        raise RuntimeError(install_msg) from exc

    try:
        pd_version = meta.version("powderday")
    except Exception:
        pd_version = str(getattr(powderday, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"parameters_model": str(inputs)}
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

    def _confine_and_stat(raw_path, allowed_exts, max_bytes, label, read_bytes=False, require_hdf5=False):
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
        raw_data = None
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
            if read_bytes or require_hdf5:
                with os.fdopen(fd, "rb") as fh:
                    fd = -1
                    if require_hdf5 and not read_bytes:
                        head = fh.read(8)
                        if head != b"\x89HDF\r\n\x1a\n":
                            raise ValueError(f"{label} {p.name!r} is not a valid HDF5 file")
                    else:
                        raw_data = fh.read(max_bytes + 1)
                        if len(raw_data) > max_bytes:
                            raise ValueError(
                                f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)"
                            )
        finally:
            if fd >= 0:
                os.close(fd)
        return open_target, raw_data

    def _resolve_pd_cli():
        raw_env = os.environ.get("POWDERDAY_EXE")
        if raw_env is not None:
            val = raw_env.strip()
            if val and "\x00" not in val and not any(ord(c) < 32 for c in val):
                cand = Path(val)
                try:
                    lst = cand.lstat()
                except OSError:
                    lst = None
                if (
                    lst is not None
                    and stat.S_ISREG(lst.st_mode)
                    and not stat.S_ISLNK(lst.st_mode)
                    and os.access(cand, os.X_OK)
                ):
                    return cand.resolve()
        found = shutil.which("pd_front_end.py")
        if found:
            cand = Path(found)
            if cand.is_file() and os.access(cand, os.X_OK):
                return cand.resolve()
        return None

    pd_cli = _resolve_pd_cli()
    if pd_cli is None:
        raise RuntimeError(
            "powderday is installed, but the `pd_front_end.py` CLI executable was not found "
            "(add `pd_front_end.py` to PATH or set `POWDERDAY_EXE`). "
            "Docs: https://powderday.readthedocs.io/"
        )

    model_raw = inputs_map.get("parameters_model")
    snap_raw = inputs_map.get("snapshot")
    snap_path = None
    if snap_raw is not None and str(snap_raw).strip():
        snap_path, _ = _confine_and_stat(
            snap_raw,
            {".hdf5", ".h5"},
            256_000_000,
            "Powderday HDF5 snapshot",
            require_hdf5=True,
        )

    if snap_path is None and (model_raw is None or not str(model_raw).strip()):
        raise ValueError(
            "powderday requires an uploaded HDF5 snapshot or parameters_model.py "
            "(no synthetic radiative-transfer fallback)"
        )

    if model_raw is not None and str(model_raw).strip():
        model_path, model_bytes = _confine_and_stat(
            model_raw,
            {".py", ".txt"},
            4_000_000,
            "Powderday parameters_model.py",
            read_bytes=True,
        )
        model_text = model_bytes.decode("utf-8")
        try:
            ast.parse(model_text, filename=model_path.name)
        except SyntaxError as exc:
            raise ValueError(f"Powderday parameters_model.py has invalid Python syntax: {exc}") from exc
        model_source = model_path.name
    else:
        assert snap_path is not None
        hydro_dir_str = f"{str(snap_path.parent).rstrip('/')}/"
        snap_name_str = snap_path.name
        model_text = (
            "snapshot_num = 0\n"
            "snapnum_str = '000'\n"
            f"hydro_dir = {hydro_dir_str!r}\n"
            f"snapshot_name = {snap_name_str!r}\n"
            "PD_output_dir = '.'\n"
            "Auto_TF_file = 'snap000.logical'\n"
            "Auto_dustdens_file = 'snap000.dustdens'\n"
            "inputfile = './example.000.rtin'\n"
            "outputfile = './example.000.rtout'\n"
            "x_cent = 0.0\n"
            "y_cent = 0.0\n"
            "z_cent = 0.0\n"
            f"TCMB = {2.73 * (1.0 + redshift):.4f}\n"
            f"THETA = [{incl:.2f}]\n"
            "PHI = [0.0]\n"
        )
        model_source = "generated"

    dust_dir_env = os.environ.get("POWDERDAY_DUST_DIR", "").strip()
    dust_dir_str = f"{dust_dir_env.rstrip('/')}/" if dust_dir_env else ""
    dust_file_str = dust_file_map[dust_law]
    pd_source_dir_str = f"{str(Path(getattr(powderday, '__file__', '.')).resolve().parent).rstrip('/')}/"

    master_text = (
        f"pd_source_dir = {pd_source_dir_str!r}\n"
        "oref = 0\n"
        "n_ref = 32\n"
        "zoom_box_len = 50\n"
        "bbox_lim = 1.e5\n"
        "n_processes = 1\n"
        "n_MPI_processes = 1\n"
        f"n_photons_initial = {n_photons}\n"
        f"n_photons_imaging = {n_photons}\n"
        f"n_photons_raytracing_sources = {n_photons}\n"
        f"n_photons_raytracing_dust = {n_photons}\n"
        f"n_photons_DIG = {n_photons}\n"
        "FORCE_RANDOM_SEED = False\n"
        "seed = -12345\n"
        f"dustdir = {dust_dir_str!r}\n"
        f"dustfile = {dust_file_str!r}\n"
        "PAH = True\n"
        "dust_grid_type = 'dtm'\n"
        f"dusttometals_ratio = {dtm:.4f}\n"
        "enforce_energy_range = False\n"
        "SUBLIMATION = False\n"
        "SUBLIMATION_TEMPERATURE = 1600.0\n"
        "otf_extinction = False\n"
        "draine21_pah_model = False\n"
        "separate_into_dust_species = False\n"
        "FORCE_BINNED = True\n"
        "max_age_direct = 1.e-2\n"
        "imf_type = 2\n"
        "imf1 = 1.3\n"
        "imf2 = 2.3\n"
        "imf3 = 2.3\n"
        "pagb = 1\n"
        "add_agb_dust_model = False\n"
        "alpha_enhance = False\n"
        "add_neb_emission = False\n"
        "use_cloudy_tables = True\n"
        "CF_on = False\n"
        "birth_cloud_clearing_age = 0.01\n"
        "Z_init = 0\n"
        "disk_stars_age = 8\n"
        "bulge_stars_age = 8\n"
        "disk_stars_metals = 19\n"
        "bulge_stars_metals = 19\n"
        "N_STELLAR_AGE_BINS = 100\n"
        "BH_SED = False\n"
        "BH_model = 'Nenkova'\n"
        "BH_modelfile = ''\n"
        "BH_var = False\n"
        "NTHETA = 1\n"
        "NPHI = 1\n"
        "SED = True\n"
        "SED_MONOCHROMATIC = False\n"
        "FIX_SED_MONOCHROMATIC_WAVELENGTHS = False\n"
        "IMAGING = False\n"
        "IMAGING_TRANSMISSION_FILTER = False\n"
        "SKIP_RT = False\n"
        "MANUAL_ORIENTATION = True\n"
        f"THETA = [{incl:.2f}]\n"
        "PHI = [0.0]\n"
        "filterdir = ''\n"
        "filterfiles = ['pdfilters.dat']\n"
        "PAH_frac = {'usg': 0.0586, 'vsg': 0.1351, 'big': 0.8063}\n"
        "SOURCES_RANDOM_POSITIONS = False\n"
        "SOURCES_IN_CENTER = False\n"
        "STELLAR_SED_WRITE = False\n"
        "SKIRT_DATA_DUMP = False\n"
        "REMOVE_INPUT_SEDS = False\n"
        "SUPER_SIMPLE_SED = False\n"
        "SKIP_GRID_READIN = False\n"
        "CONSTANT_DUST_GRID = False\n"
        "N_MASS_BINS = 1\n"
        "FORCE_STELLAR_AGES = False\n"
        "FORCE_STELLAR_AGES_VALUE = 0.05\n"
        "FORCE_STELLAR_METALLICITIES = False\n"
        "FORCE_STELLAR_METALLICITIES_VALUE = 0.013\n"
        "NEB_DEBUG = False\n"
        "OTF_EXTINCTION_MRN_FORCE = False\n"
    )

    sed_rows = []
    backend_used = None
    with tempfile.TemporaryDirectory(prefix="cgs-powderday-lab-") as tmp:
        tmp_dir = Path(tmp)
        (tmp_dir / "parameters_master.py").write_text(master_text, encoding="utf-8")
        (tmp_dir / "parameters_model.py").write_text(model_text, encoding="utf-8")

        log(f"Running {pd_cli.name} ({pd_version}) with Hyperion")
        proc = subprocess.run(
            [sys.executable, str(pd_cli), ".", "parameters_master", "parameters_model"],
            cwd=str(tmp_dir),
            shell=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=600,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise RuntimeError(
                f"Powderday CLI exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        sed_files = sorted(tmp_dir.glob("*.sed")) + sorted(tmp_dir.glob("rtout*.rtout"))
        if sed_files:
            try:
                import hyperion.model as hyp_model
            except ImportError as exc:
                raise RuntimeError(
                    "Powderday produced output but `hyperion` is not installed to read SEDs. "
                    f"{install_msg}"
                ) from exc
            mo = hyp_model.ModelOutput(str(sed_files[0]))
            sed_obj = mo.get_sed(inclination=0, aperture=-1)
            if hasattr(sed_obj, "wav") and hasattr(sed_obj, "val"):
                wav_seq, val_seq = sed_obj.wav, sed_obj.val
            elif isinstance(sed_obj, (tuple, list)) and len(sed_obj) >= 2:
                wav_seq, val_seq = sed_obj[0], sed_obj[1]
            else:
                raise RuntimeError("hyperion ModelOutput.get_sed() returned an unexpected object")
            for wav, flx in zip(wav_seq, val_seq):
                wf, ff = fin(wav), fin(flx)
                if wf is not None and ff is not None:
                    sed_rows.append({"wavelength_um": wf, "flux": ff})
            backend_used = "pd_front_end.py"

    if not sed_rows:
        raise RuntimeError(
            "powderday CLI completed, but no radiative-transfer SED file (*.sed / rtout*.rtout) "
            "was produced (verify `dustdir`/`dustfile`, snapshot path, and FSPS `SPS_HOME`). "
            "Docs: https://powderday.readthedocs.io/"
        )

    if _plot_data is not None:
        _plot_data["wav"] = [r["wavelength_um"] for r in sed_rows]
        _plot_data["flux"] = [r["flux"] for r in sed_rows]

    return {
        "toolkit": "powderday",
        "powderday_version": pd_version,
        "backend": backend_used,
        "model_source": model_source,
        "snapshot_suite": suite,
        "dust_law": dust_law,
        "n_sed_points": len(sed_rows),
        "sed": sed_rows[:256],
    }


def _figure(res, png_path, plot_data=None):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else {}
    fig, ax = plt.subplots(figsize=(7.0, 3.8), dpi=120)
    wav = src.get("wav", [])
    flux = src.get("flux", [])
    if wav and flux:
        ax.loglog(wav, flux, color="#0f766e", lw=1.8)
    ax.set_xlabel("Wavelength (um)")
    ax.set_ylabel("Emergent SED")
    ax.set_title(f"Powderday SED ({res['snapshot_suite']}, {res['dust_law']})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_powderday(ctx, inputs, options):
    ctx.progress(None, "checking and running Powderday 3D dust RT")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("3D dust radiative transfer", "powderday", res["powderday_version"], module="powderday")
    ctx.progress(0.75, "writing results")
    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["powderday version", res["powderday_version"]],
        ["Backend", res["backend"]],
        ["Model config", res["model_source"]],
        ["Snapshot suite", res["snapshot_suite"]],
        ["Dust law", res["dust_law"]],
        ["SED points", res["n_sed_points"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "Powderday execution summary")

    scols = [
        {"id": "wavelength_um", "label": "Wavelength", "unit": "um"},
        {"id": "flux", "label": "Flux"},
    ]
    rel = ctx.write_json("sed.json", _table(scols, [[r["wavelength_um"], r["flux"]] for r in res["sed"]]))
    ctx.artifact("table", rel, "Powderday emergent SED")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.9, "plotting emergent SED")
        try:
            _figure(res, ctx.out_dir / "powderday.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/powderday.png", "Powderday emergent SED")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "powderday_version": res["powderday_version"],
        "backend": res["backend"],
        "n_sed_points": res["n_sed_points"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with powderday directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Powderday lab run directly.\n\n'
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
        "    print('powderday ok:', res['n_sed_points'])\n"
    )
