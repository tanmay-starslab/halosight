"""Powderday lab adapter: strict preflight and 3D dust radiative transfer via powderday.

`compute` uses only Python stdlib (plus static `import powderday` / `import hyperion.model`
when installed) and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream Powderday / Hyperion 3D dust RT, or fail honestly when missing."""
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
        "needs powderday, not installed. Official install: "
        "`pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion` "
        "(powderday is installed from the git repository rather than PyPI, and requires "
        "FSPS with `SPS_HOME` and Hyperion). Docs: https://powderday.readthedocs.io/"
    )

    suite = str(opt.get("snapshot_suite", "fire2")).strip().lower()
    if suite not in ("fire2", "illustris_tng", "gizmo_simba", "custom"):
        raise ValueError(f"Unsupported snapshot_suite {suite!r}")
    dust_law = str(opt.get("dust_law", "draine_mw")).strip().lower()
    if dust_law not in ("draine_mw", "calzetti", "smc"):
        raise ValueError(f"Unsupported dust_law {dust_law!r}")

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
                if cand.is_file() and os.access(cand, os.X_OK):
                    return cand.resolve()
        found = shutil.which("pd_front_end.py")
        if found:
            cand = Path(found)
            if cand.is_file() and os.access(cand, os.X_OK):
                return cand.resolve()
        return None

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

    if model_raw is not None and str(model_raw).strip():
        model_path, model_bytes = _confine_and_stat(
            model_raw,
            {".py", ".txt"},
            4_000_000,
            "Powderday parameters_model.py",
            read_bytes=True,
        )
        model_text = model_bytes.decode("utf-8")
        model_source = model_path.name
    else:
        snap_dir_str = str(snap_path.parent) if snap_path is not None else "."
        snap_name_str = snap_path.name if snap_path is not None else "snapshot.hdf5"
        model_text = (
            f"snapshot_dir = {snap_dir_str!r}\n"
            f"snapshot_name = {snap_name_str!r}\n"
            f"output_dir = '.'\n"
            f"output_num = 0\n"
            f"theta = [{incl:.2f}]\n"
            f"phi = [0.0]\n"
        )
        model_source = "generated"

    master_text = (
        f"dust_grid_type = 'dtm'\n"
        f"dust_to_metals_ratio = {dtm:.4f}\n"
        f"dust_type = {dust_law!r}\n"
        f"n_photons_initial = {n_photons}\n"
        f"n_photons_imaging = {n_photons}\n"
        f"redshift = {redshift:.4f}\n"
    )

    sed_rows = []
    backend_used = None
    with tempfile.TemporaryDirectory(prefix="cgs-powderday-lab-") as tmp:
        tmp_dir = Path(tmp)
        (tmp_dir / "parameters_master.py").write_text(master_text, encoding="utf-8")
        (tmp_dir / "parameters_model.py").write_text(model_text, encoding="utf-8")

        run_fn = getattr(powderday, "run_sed", None)
        if callable(run_fn):
            log(f"Running powderday.run_sed ({pd_version})")
            res = run_fn(
                str(tmp_dir),
                master_file="parameters_master",
                model_file="parameters_model",
                params={
                    "snapshot_suite": suite,
                    "dust_law": dust_law,
                    "dust_to_metals_ratio": dtm,
                    "inclination_deg": incl,
                    "redshift": redshift,
                    "n_photons": n_photons,
                },
            )
            if isinstance(res, dict) and "wavelength_um" in res and "flux" in res:
                for wav, flx in zip(res["wavelength_um"], res["flux"]):
                    wf, ff = fin(wav), fin(flx)
                    if wf is not None and ff is not None:
                        sed_rows.append({"wavelength_um": wf, "flux": ff})
                backend_used = "powderday.run_sed"

        if not sed_rows:
            pd_cli = _resolve_pd_cli()
            if pd_cli is not None:
                log(f"Running {pd_cli.name} with Hyperion")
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
                            "Official install: `pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion`"
                        ) from exc
                    mo = hyp_model.ModelOutput(str(sed_files[0]))
                    sed_obj = mo.get_sed(inclination=0, aperture=-1)
                    for wav, flx in zip(getattr(sed_obj, "wav", []), getattr(sed_obj, "val", [])):
                        wf, ff = fin(wav), fin(flx)
                        if wf is not None and ff is not None:
                            sed_rows.append({"wavelength_um": wf, "flux": ff})
                    backend_used = "pd_front_end.py"

    if not sed_rows:
        raise RuntimeError(
            "powderday is installed, but neither `powderday.run_sed` nor `pd_front_end.py` "
            "produced a radiative-transfer SED (supply a hydro snapshot + parameters_model.py "
            "with FSPS SPS_HOME and Hyperion configured). Docs: https://powderday.readthedocs.io/"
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
