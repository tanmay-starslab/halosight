"""Cloudy lab adapter: strict external-binary preflight and execution via CLOUDY_EXE / cloudy.

`compute` uses only Python stdlib and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute the real external Cloudy binary or fail honestly when not installed."""
    import math
    import os
    import shutil
    import subprocess
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs cloudy, not installed. Official install: "
        "`mamba install -c conda-forge cloudy` or build Cloudy c23.01 from source "
        "(https://gitlab.nublado.org/cloudy/cloudy) and set CLOUDY_EXE or add `cloudy` to PATH. "
        "Docs: https://www.nublado.org/"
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

    exe = _resolve_exe(["CLOUDY_EXE"], ["cloudy", "cloudy.exe"])
    if exe is None:
        raise RuntimeError(install_msg)

    if isinstance(inputs, (str, Path)):
        inputs_map = {"input_deck": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    deck_raw = inputs_map.get("input_deck")
    if deck_raw is not None and str(deck_raw).strip():
        deck_path = Path(str(deck_raw))
        if not deck_path.is_file():
            raise FileNotFoundError(f"Cloudy input deck not found: {deck_path}")
        deck_text = deck_path.read_text(encoding="utf-8")
        if not deck_text.strip():
            raise ValueError(f"Cloudy input deck is empty: {deck_path.name}")
        deck_source = deck_path.name
    else:
        t_k = float(opt.get("temperature_k", 40000.0))
        log_u = float(opt.get("log_u", -2.0))
        log_nh = float(opt.get("log_nh_cm3", 2.0))
        z_sun = float(opt.get("metallicity_zsun", 1.0))
        stop_nh = float(opt.get("stop_column_log_nh", 21.0))
        for name, val in (
            ("temperature_k", t_k),
            ("log_u", log_u),
            ("log_nh_cm3", log_nh),
            ("metallicity_zsun", z_sun),
            ("stop_column_log_nh", stop_nh),
        ):
            if not math.isfinite(val):
                raise ValueError(f"{name} must be finite")
        if t_k <= 0.0 or z_sun <= 0.0:
            raise ValueError("temperature_k and metallicity_zsun must be > 0")
        deck_text = (
            f"blackbody {t_k:.6g} K\n"
            f"ionization parameter {log_u:.4f}\n"
            f"hden {log_nh:.4f}\n"
            f"metals {z_sun:.6g} linear\n"
            f"stop column density {stop_nh:.4f}\n"
            "stop temperature off\n"
            'save overview "halosight_cloudy.ovr" last\n'
        )
        deck_source = "generated"

    log(f"Running Cloudy executable: {exe.name}")
    with tempfile.TemporaryDirectory(prefix="cgs-cloudy-lab-") as tmp:
        in_file = Path(tmp) / "halosight_cloudy.in"
        in_file.write_text(deck_text, encoding="utf-8")
        proc = subprocess.run(
            [str(exe), "-r", "halosight_cloudy"],
            cwd=tmp,
            shell=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=300,
        )
        out_file = Path(tmp) / "halosight_cloudy.out"
        ovr_file = Path(tmp) / "halosight_cloudy.ovr"
        out_text = out_file.read_text(encoding="utf-8", errors="replace") if out_file.is_file() else proc.stdout
        ovr_lines = ovr_file.read_text(encoding="utf-8", errors="replace").splitlines() if ovr_file.is_file() else []
        if proc.returncode != 0:
            detail = (proc.stderr or out_text or "").strip().splitlines()[-3:]
            raise RuntimeError(
                f"Cloudy exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        return {
            "toolkit": "cloudy",
            "executable": exe.name,
            "deck_source": deck_source,
            "returncode": int(proc.returncode),
            "output_lines": len(out_text.splitlines()),
            "overview_rows": max(0, len(ovr_lines) - 1),
            "stdout_tail": "\n".join(out_text.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_cloudy(ctx, inputs, options):
    ctx.progress(None, "checking and running external Cloudy binary")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("photoionization radiative transfer", "cloudy", res["executable"])
    ctx.progress(0.8, "writing results")
    cols = [
        {"id": "field", "label": "Field"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["Executable", res["executable"]],
        ["Input deck", res["deck_source"]],
        ["Exit code", res["returncode"]],
        ["Output lines", res["output_lines"]],
        ["Overview rows", res["overview_rows"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "Cloudy execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "executable": res["executable"],
        "returncode": res["returncode"],
        "output_lines": res["output_lines"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with Cloudy directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Cloudy lab run directly.\n\n'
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
        "    print('cloudy ok:', res['executable'])\n"
    )
