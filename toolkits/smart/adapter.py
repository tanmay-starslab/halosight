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
    import stat
    from pathlib import Path

    install_msg = (
        "needs smart, not installed. Official install: no PyPI package — install SMART from "
        "https://github.com/ch-var/SMART (not distributed on PyPI; clone "
        "`https://github.com/ch-var/SMART` and install with `emcee` and `astropy`). "
        "Docs: https://github.com/ch-var/SMART"
    )

    redshift = float(opt.get("redshift", 2.4))
    n_walkers = int(opt.get("n_walkers", 16))
    n_steps = int(opt.get("n_steps", 320))
    burn_in = float(opt.get("burn_in_frac", 0.35))
    seed = int(opt.get("seed", 42))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()

    for pname, val in (("redshift", redshift), ("burn_in_frac", burn_in)):
        if not math.isfinite(val):
            raise ValueError(f"smart parameter {pname!r} must be finite")
    if not (0.0 <= redshift <= 15.0):
        raise ValueError("redshift must be in [0, 15]")
    if not (8 <= n_walkers <= 32):
        raise ValueError("n_walkers must be in [8, 32]")
    if not (100 <= n_steps <= 1200):
        raise ValueError("n_steps must be in [100, 1200]")
    if not (0.1 <= burn_in <= 0.75):
        raise ValueError("burn_in_frac must be in [0.1, 0.75]")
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
        smart_version = str(getattr(smart_mod, "__version__", "installed"))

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

    phot_rows = []
    phot_source = "none"
    phot_raw = inputs_map.get("photometry")
    if phot_raw is not None and str(phot_raw).strip():
        phot_source, phot_text = _confine_and_read(
            phot_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "SMART photometry table"
        )
        sep = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}[delim_opt]
        for raw_line in phot_text.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [c.strip() for c in line.split(",")] if (delim_opt == "auto" and "," in line) else line.split(sep)
            if len(parts) < 3:
                continue
            try:
                flx = float(parts[1])
                err = float(parts[2])
            except ValueError:
                continue
            if math.isfinite(flx) and math.isfinite(err) and err > 0.0:
                phot_rows.append({"band": parts[0], "flux_ujy": flx, "err_ujy": err})
        if not phot_rows:
            raise ValueError(f"Photometry table {phot_source!r} yielded zero valid (band, flux_ujy, err_ujy) rows")

    cfg = {
        "redshift": redshift,
        "photometry": phot_rows,
        "n_walkers": n_walkers,
        "n_steps": n_steps,
        "burn_in_frac": burn_in,
        "seed": seed,
    }

    raw_out = None
    for fn_name in ("run_sed_fit", "run_fit", "fit_sed", "fit", "run"):
        fn = getattr(smart_mod, fn_name, None)
        if callable(fn):
            log(f"Running SMART.{fn_name} ({smart_version}) at z={redshift:.3f}")
            raw_out = fn(cfg)
            break

    if not isinstance(raw_out, dict):
        raise RuntimeError(
            "SMART is installed, but no supported fit callable (run_sed_fit/run_fit/fit_sed/fit/run) "
            "returned a result dictionary. Docs: https://github.com/ch-var/SMART"
        )

    raw_spec = raw_out.get("sed_curve") or raw_out.get("emergent_spectrum") or raw_out.get("spectrum") or []
    sed_rows = []
    for pt in raw_spec[:512]:
        if not isinstance(pt, dict):
            continue
        wav = fin(pt.get("wavelength_obs_um", pt.get("wavelength_um", pt.get("coord"))))
        flx = fin(pt.get("total_ujy", pt.get("flux_emergent", pt.get("flux_ujy"))))
        if wav is not None and flx is not None:
            sed_rows.append({"wavelength_um": wav, "flux_ujy": flx})

    if not sed_rows:
        raise RuntimeError(
            "SMART fit returned no finite SED curve points; verify SMART radiative-transfer "
            "templates and photometry inputs. Docs: https://github.com/ch-var/SMART"
        )

    if _plot_data is not None:
        _plot_data["wav"] = [r["wavelength_um"] for r in sed_rows]
        _plot_data["flux"] = [r["flux_ujy"] for r in sed_rows]

    best_fit = raw_out.get("best_fit") if isinstance(raw_out.get("best_fit"), dict) else {}
    return {
        "toolkit": "smart",
        "smart_version": smart_version,
        "photometry_source": phot_source,
        "n_photometry_bands": len(phot_rows),
        "redshift": redshift,
        "n_sed_points": len(sed_rows),
        "best_fit": best_fit,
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
        ax.loglog(wav, flux, color="#9333ea", lw=1.8)
    ax.set_xlabel("Observed wavelength (um)")
    ax.set_ylabel("Flux density (uJy)")
    ax.set_title(f"SMART RT SED (z={res['redshift']:.2f})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_smart(ctx, inputs, options):
    ctx.progress(None, "checking and running SMART radiative-transfer SED fitter")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("radiative-transfer SED fitting", "smart", res["smart_version"], module="smart")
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
        ["SED points", res["n_sed_points"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "SMART execution summary")

    scols = [
        {"id": "wavelength_um", "label": "Wavelength", "unit": "um"},
        {"id": "flux_ujy", "label": "Flux", "unit": "uJy"},
    ]
    rel = ctx.write_json("sed.json", _table(scols, [[r["wavelength_um"], r["flux_ujy"]] for r in res["sed"]]))
    ctx.artifact("table", rel, "SMART best-fit RT SED")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.9, "plotting SMART RT SED")
        try:
            _figure(res, ctx.out_dir / "smart.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/smart.png", "SMART best-fit RT SED")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "smart_version": res["smart_version"],
        "redshift": res["redshift"],
        "n_sed_points": res["n_sed_points"],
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
        "    print('smart ok:', res['n_sed_points'])\n"
    )
