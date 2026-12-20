"""XSPEC lab adapter: strict HEASoft xspec / pyxspec preflight and execution.

`compute` uses only Python stdlib (plus static `import xspec` when pyxspec is installed)
and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute HEASoft xspec or pyxspec, or fail honestly when not installed."""
    import importlib.metadata as meta
    import math
    import os
    import shutil
    import subprocess
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs xspec, not installed. Official install: "
        "install NASA HEASoft (which provides both `xspec` and `pyxspec`), source `$HEADAS/headas-init.sh`, "
        "or set XSPEC_EXE / add `xspec` to PATH. Docs: https://heasarc.gsfc.nasa.gov/xanadu/xspec/"
    )

    def _valid_exe(path_obj):
        return path_obj.is_file() and os.access(path_obj, os.X_OK)

    def _resolve_xspec_exe():
        headas = os.environ.get("HEADAS")
        if headas is not None:
            h_trim = headas.strip()
            if h_trim and "\x00" not in h_trim and not any(ord(c) < 32 for c in h_trim):
                for name in ("xspec", "xspec.exe"):
                    cand = Path(h_trim) / "bin" / name
                    if _valid_exe(cand):
                        return cand.resolve()
        raw = os.environ.get("XSPEC_EXE")
        if raw is not None:
            val = raw.strip()
            if val and "\x00" not in val and not any(ord(c) < 32 for c in val):
                if os.sep not in val and "/" not in val:
                    found = shutil.which(val)
                    if found and _valid_exe(Path(found)):
                        return Path(found).resolve()
                elif _valid_exe(Path(val)):
                    return Path(val).resolve()
        for name in ("xspec", "xspec.exe"):
            found = shutil.which(name)
            if found and _valid_exe(Path(found)):
                return Path(found).resolve()
        return None

    iface = str(opt.get("interface", "auto")).strip().lower()
    if iface not in ("auto", "xspec", "pyxspec"):
        raise ValueError(f"Unsupported interface {iface!r}; expected auto, xspec, or pyxspec")

    exe = _resolve_xspec_exe() if iface in ("auto", "xspec") else None
    pyxspec_mod = None
    if iface == "pyxspec" or (iface == "auto" and exe is None):
        try:
            import xspec as pyxspec_mod  # noqa: PLC0415
        except ImportError:
            pyxspec_mod = None

    if iface == "xspec" and exe is None:
        raise RuntimeError(install_msg)
    if iface == "pyxspec" and pyxspec_mod is None:
        raise RuntimeError(install_msg)
    if exe is None and pyxspec_mod is None:
        raise RuntimeError(install_msg)

    model_name = str(opt.get("model", "tbabs*powerlaw")).strip()
    if model_name not in ("tbabs*powerlaw", "tbabs*apec", "tbabs*diskbb"):
        raise ValueError(f"Unsupported XSPEC model {model_name!r}")
    nh = float(opt.get("nh_1e22", 0.05))
    gamma = float(opt.get("photon_index", 1.8))
    kt_kev = float(opt.get("kt_kev", 2.0))
    for name, val in (("nh_1e22", nh), ("photon_index", gamma), ("kt_kev", kt_kev)):
        if not math.isfinite(val):
            raise ValueError(f"{name} must be finite")
    if nh < 0.0 or kt_kev <= 0.0:
        raise ValueError("nh_1e22 must be >= 0 and kt_kev must be > 0")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"script": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    script_raw = inputs_map.get("script")
    xcm_lines = []
    input_source = "generated"
    if script_raw is not None and str(script_raw).strip():
        sp = Path(str(script_raw))
        if not sp.is_file():
            raise FileNotFoundError(f"XSPEC input file not found: {sp}")
        if sp.suffix.lower() in (".pha", ".fits"):
            xcm_lines.append(f"data 1 {sp.resolve()}")
        else:
            text = sp.read_text(encoding="utf-8")
            if not text.strip():
                raise ValueError(f"XSPEC script is empty: {sp.name}")
            xcm_lines.extend(text.splitlines())
        input_source = sp.name

    if not xcm_lines or xcm_lines[-1].strip().lower() not in ("exit", "quit"):
        if input_source == "generated" or (script_raw and Path(str(script_raw)).suffix.lower() in (".pha", ".fits")):
            if model_name == "tbabs*powerlaw":
                xcm_lines.append(f"model tbabs*powerlaw & {nh:.6g} & {gamma:.6g} & 1.0")
            elif model_name == "tbabs*apec":
                xcm_lines.append(f"model tbabs*apec & {nh:.6g} & {kt_kev:.6g} & 1.0 & 0.0 & 1.0")
            else:
                xcm_lines.append(f"model tbabs*diskbb & {nh:.6g} & {kt_kev:.6g} & 1.0")
            xcm_lines.extend(["show parameters", "flux 0.5 10.0"])
        xcm_lines.append("exit")

    if exe is not None:
        log(f"Running HEASoft XSPEC binary: {exe.name}")
        with tempfile.TemporaryDirectory(prefix="cgs-xspec-lab-") as tmp:
            xcm_path = Path(tmp) / "halosight_xspec.xcm"
            xcm_path.write_text("\n".join(xcm_lines) + "\n", encoding="utf-8")
            proc = subprocess.run(
                [str(exe), "-", "halosight_xspec.xcm"],
                cwd=tmp,
                shell=False,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=300,
            )
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
                raise RuntimeError(
                    f"xspec exited with code {proc.returncode}: {' | '.join(detail)}"
                )
            return {
                "toolkit": "xspec",
                "backend": "xspec_cli",
                "executable": exe.name,
                "model": model_name,
                "input_source": input_source,
                "returncode": int(proc.returncode),
                "output_lines": len(proc.stdout.splitlines()),
                "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
            }

    log("Running HEASoft pyxspec (import xspec)")
    try:
        pkg_ver = meta.version("pyxspec")
    except Exception:
        pkg_ver = str(getattr(pyxspec_mod, "__version__", "installed"))
    pyxspec_mod.AllModels.clear()
    if model_name == "tbabs*powerlaw":
        m_obj = pyxspec_mod.Model("tbabs*powerlaw", setPars={1: nh, 2: gamma, 3: 1.0})
    elif model_name == "tbabs*apec":
        m_obj = pyxspec_mod.Model("tbabs*apec", setPars={1: nh, 2: kt_kev, 3: 1.0, 4: 0.0, 5: 1.0})
    else:
        m_obj = pyxspec_mod.Model("tbabs*diskbb", setPars={1: nh, 2: kt_kev, 3: 1.0})
    pyxspec_mod.AllModels.calcFlux("0.5 10.0")
    flux_info = getattr(m_obj, "flux", None)
    return {
        "toolkit": "xspec",
        "backend": "pyxspec",
        "executable": f"pyxspec {pkg_ver}",
        "model": model_name,
        "input_source": input_source,
        "returncode": 0,
        "flux_0p5_10_kev": float(flux_info[0]) if isinstance(flux_info, (list, tuple)) and flux_info else None,
    }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_xspec(ctx, inputs, options):
    ctx.progress(None, "checking and running HEASoft xspec / pyxspec")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("X-ray spectral modeling", res["backend"], res["executable"])
    ctx.progress(0.8, "writing results")
    cols = [
        {"id": "field", "label": "Field"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["Backend", res["backend"]],
        ["Executable / version", res["executable"]],
        ["Model", res["model"]],
        ["Input source", res["input_source"]],
        ["Exit code", res["returncode"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "XSPEC execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "backend": res["backend"],
        "executable": res["executable"],
        "returncode": res["returncode"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with XSPEC directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight XSPEC lab run directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        '"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('xspec ok:', res['backend'])\n"
    )
