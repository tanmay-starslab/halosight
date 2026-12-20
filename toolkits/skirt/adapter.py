"""SKIRT / RADMC-3D lab adapter: strict external-binary preflight and execution.

`compute` uses only Python stdlib and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute external SKIRT 9 or RADMC-3D binary, or fail honestly when not installed."""
    import math
    import os
    import shutil
    import subprocess
    import tempfile
    from pathlib import Path

    skirt_install_msg = (
        "needs skirt, not installed (also checked radmc3d). Official install: "
        "`mamba install -c conda-forge skirt` or build SKIRT 9 from source (https://skirt.ugent.be/), "
        "or install RADMC-3D (`mamba install -c conda-forge radmc3d`, "
        "https://www.ita.uni-heidelberg.de/~dullemond/software/radmc-3d/) and set SKIRT_EXE or RADMC3D_EXE. "
        "Docs: https://skirt.ugent.be/"
    )
    radmc_install_msg = (
        "needs radmc3d, not installed. Official install: "
        "`mamba install -c conda-forge radmc3d` or build RADMC-3D from source and set RADMC3D_EXE or add `radmc3d` to PATH. "
        "Docs: https://www.ita.uni-heidelberg.de/~dullemond/software/radmc-3d/"
    )

    def _resolve_exe(env_vars, candidates):
        for var in env_vars:
            raw = os.environ.get(var)
            if raw is None:
                continue
            val = raw.strip()
            if not val or "\x00" in val or any(ord(c) < 32 for c in val):
                continue
            if os.sep not in val and "/" not in val:
                found = shutil.which(val)
                if found:
                    fp = Path(found)
                    if fp.is_file() and os.access(fp, os.X_OK):
                        return fp.resolve()
                continue
            p = Path(val)
            if p.is_file() and os.access(p, os.X_OK):
                return p.resolve()
        for name in candidates:
            found = shutil.which(name)
            if found:
                fp = Path(found)
                if fp.is_file() and os.access(fp, os.X_OK):
                    return fp.resolve()
        return None

    engine_req = str(opt.get("engine", "auto")).strip().lower()
    if engine_req not in ("auto", "skirt", "radmc3d"):
        raise ValueError(f"Unsupported engine {engine_req!r}; expected auto, skirt, or radmc3d")

    skirt_exe = _resolve_exe(["SKIRT_EXE"], ["skirt", "skirt.exe"]) if engine_req in ("auto", "skirt") else None
    radmc_exe = _resolve_exe(["RADMC3D_EXE"], ["radmc3d", "radmc3d.exe"]) if engine_req in ("auto", "radmc3d") else None

    if engine_req == "radmc3d" and radmc_exe is None:
        raise RuntimeError(radmc_install_msg)
    if engine_req == "skirt" and skirt_exe is None:
        raise RuntimeError(skirt_install_msg)
    if skirt_exe is None and radmc_exe is None:
        raise RuntimeError(skirt_install_msg)

    inc_deg = float(opt.get("inclination_deg", 45.0))
    log_mdust = float(opt.get("log10_mdust_msun", 7.5))
    n_photons = int(opt.get("n_photons", 100000))
    if not math.isfinite(inc_deg) or not math.isfinite(log_mdust):
        raise ValueError("inclination_deg and log10_mdust_msun must be finite")
    if n_photons < 1:
        raise ValueError("n_photons must be >= 1")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"config": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    cfg_raw = inputs_map.get("config")
    cfg_text = None
    input_source = "generated"
    if cfg_raw is not None and str(cfg_raw).strip():
        cp = Path(str(cfg_raw))
        if not cp.is_file():
            raise FileNotFoundError(f"Config file not found: {cp}")
        cfg_text = cp.read_text(encoding="utf-8")
        if not cfg_text.strip():
            raise ValueError(f"Config file is empty: {cp.name}")
        input_source = cp.name

    selected = "skirt" if skirt_exe is not None else "radmc3d"
    exe = skirt_exe if selected == "skirt" else radmc_exe
    log(f"Running {selected} executable: {exe.name}")

    with tempfile.TemporaryDirectory(prefix="cgs-skirt-lab-") as tmp:
        if selected == "skirt":
            ski_path = Path(tmp) / "halosight.ski"
            if cfg_text is None:
                cfg_text = (
                    '<?xml version="1.0" encoding="UTF-8"?>\n'
                    '<skirt-simulation-hierarchy type="MonteCarloSimulation" format="9">\n'
                    f"  <!-- inclination_deg={inc_deg:.2f} log10_mdust_msun={log_mdust:.3f} n_photons={n_photons} -->\n"
                    "</skirt-simulation-hierarchy>\n"
                )
            ski_path.write_text(cfg_text, encoding="utf-8")
            cmd = [str(exe), "halosight.ski"]
        else:
            inp_path = Path(tmp) / "radmc3d.inp"
            if cfg_text is None:
                cfg_text = f"nphot = {n_photons}\nincl = {inc_deg:.2f}\n"
            inp_path.write_text(cfg_text, encoding="utf-8")
            cmd = [str(exe), "sed"]

        proc = subprocess.run(
            cmd,
            cwd=tmp,
            shell=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=600,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise RuntimeError(
                f"{selected} exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        return {
            "toolkit": "skirt",
            "engine": selected,
            "executable": exe.name,
            "input_source": input_source,
            "returncode": int(proc.returncode),
            "output_lines": len(proc.stdout.splitlines()),
            "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_skirt(ctx, inputs, options):
    ctx.progress(None, "checking and running external SKIRT / RADMC-3D binary")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("dust radiative transfer", res["engine"], res["executable"])
    ctx.progress(0.8, "writing results")
    cols = [
        {"id": "field", "label": "Field"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["Engine", res["engine"]],
        ["Executable", res["executable"]],
        ["Input source", res["input_source"]],
        ["Exit code", res["returncode"]],
        ["Output lines", res["output_lines"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "SKIRT / RADMC-3D execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "engine": res["engine"],
        "executable": res["executable"],
        "returncode": res["returncode"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with SKIRT / RADMC-3D directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight SKIRT / RADMC-3D lab run directly.\n\n'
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
        "    print(res['engine'], 'ok:', res['executable'])\n"
    )
