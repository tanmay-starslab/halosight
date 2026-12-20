"""Athena++ lab adapter: strict preflight and execution via ATHENA_EXE / athena or athena_read.

`compute` uses only Python stdlib (plus static `import athena_read` when installed)
and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute external Athena++ binary or athena_read.athdf, or fail honestly when missing."""
    import math
    import os
    import shutil
    import subprocess
    import tempfile
    from pathlib import Path

    athena_install_msg = (
        "needs athena, not installed (checked ATHENA_EXE/athena/athena++ and Python module athena_read). "
        "Official install: clone and compile Athena++ (`git clone https://github.com/PrincetonUniversity/athena`), "
        "then set ATHENA_EXE or add `vis/python` to PYTHONPATH for `athena_read`. "
        "Docs: https://www.athena-astro.org/"
    )
    athena_read_install_msg = (
        "needs athena_read, not installed. Official install: "
        "clone Athena++ (`git clone https://github.com/PrincetonUniversity/athena`) and add `vis/python` "
        "to PYTHONPATH (or install `athena-read`). Docs: https://www.athena-astro.org/"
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
    if engine_req not in ("auto", "athena", "athena_read"):
        raise ValueError(f"Unsupported engine {engine_req!r}; expected auto, athena, or athena_read")

    problem = str(opt.get("problem", "orszag_tang")).strip().lower()
    if problem not in ("orszag_tang", "blast", "sod", "kh"):
        raise ValueError(f"Unsupported problem {problem!r}")
    nx1 = int(opt.get("nx1", 64))
    tlim = float(opt.get("tlim", 0.5))
    if nx1 < 4 or not math.isfinite(tlim) or tlim <= 0.0:
        raise ValueError("nx1 must be >= 4 and tlim must be finite and > 0")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"input_file": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    in_raw = inputs_map.get("input_file")
    in_path = None
    if in_raw is not None and str(in_raw).strip():
        in_path = Path(str(in_raw))
        if not in_path.is_file():
            raise FileNotFoundError(f"Athena++ input file not found: {in_path}")

    is_hdf5 = in_path is not None and in_path.suffix.lower() in (".athdf", ".hdf5", ".h5")

    athena_read_mod = None
    if engine_req in ("auto", "athena_read") and (is_hdf5 or engine_req == "athena_read"):
        try:
            import athena_read as athena_read_mod  # noqa: PLC0415
        except ImportError:
            athena_read_mod = None

    if engine_req == "athena_read":
        if athena_read_mod is None:
            raise RuntimeError(athena_read_install_msg)
        if not is_hdf5:
            raise ValueError("engine='athena_read' requires an .athdf/.hdf5/.h5 snapshot input file")

    if is_hdf5 and athena_read_mod is not None:
        log(f"Reading {in_path.name} with athena_read.athdf")
        data = athena_read_mod.athdf(str(in_path))
        var_names = [str(v) for v in (data.get("VariableNames") or [])]
        return {
            "toolkit": "athena",
            "backend": "athena_read",
            "executable": "athena_read",
            "input_source": in_path.name,
            "returncode": 0,
            "time": float(data.get("Time", 0.0)),
            "cycle": int(data.get("Cycle", 0)),
            "variables": var_names,
            "output_lines": len(var_names),
        }

    if is_hdf5 and athena_read_mod is None:
        raise RuntimeError(athena_read_install_msg)

    exe = _resolve_exe(["ATHENA_EXE"], ["athena", "athena++", "athena.exe"])
    if exe is None:
        raise RuntimeError(athena_install_msg)

    if in_path is not None:
        athinput_text = in_path.read_text(encoding="utf-8")
        if not athinput_text.strip():
            raise ValueError(f"athinput file is empty: {in_path.name}")
        input_source = in_path.name
    else:
        athinput_text = (
            "<comment>\n"
            f"problem = {problem}\n\n"
            "<time>\n"
            f"tlim = {tlim:.6g}\n\n"
            "<mesh>\n"
            f"nx1 = {nx1}\n"
            f"nx2 = {nx1}\n"
        )
        input_source = "generated"

    log(f"Running Athena++ executable: {exe.name}")
    with tempfile.TemporaryDirectory(prefix="cgs-athena-lab-") as tmp:
        in_file = Path(tmp) / "athinput"
        in_file.write_text(athinput_text, encoding="utf-8")
        proc = subprocess.run(
            [str(exe), "-i", "athinput"],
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
                f"Athena++ exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        return {
            "toolkit": "athena",
            "backend": "athena_cli",
            "executable": exe.name,
            "input_source": input_source,
            "returncode": int(proc.returncode),
            "output_lines": len(proc.stdout.splitlines()),
            "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_athena(ctx, inputs, options):
    ctx.progress(None, "checking and running external Athena++ binary / athena_read")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("grid MHD", res["backend"], res["executable"])
    ctx.progress(0.8, "writing results")
    cols = [
        {"id": "field", "label": "Field"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["Backend", res["backend"]],
        ["Executable", res["executable"]],
        ["Input source", res["input_source"]],
        ["Exit code", res["returncode"]],
        ["Output lines", res["output_lines"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "Athena++ execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "backend": res["backend"],
        "executable": res["executable"],
        "returncode": res["returncode"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with Athena++ directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Athena++ lab run directly.\n\n'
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
        "    print('athena ok:', res['executable'])\n"
    )
