"""VPFIT lab adapter: strict external-binary preflight and execution via VPFIT_EXE / vpfit.

`compute` uses only Python stdlib and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute the real external VPFIT binary or fail honestly when not installed."""
    import math
    import os
    import shutil
    import stat
    import subprocess
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs vpfit, not installed. Official install: "
        "no conda or pip package is distributed; build VPFIT v12+ from source at "
        "https://people.ast.cam.ac.uk/~rfc/vpfit.html and set VPFIT_EXE or add `vpfit` to PATH. "
        "Docs: https://people.ast.cam.ac.uk/~rfc/vpfit.html"
    )

    def _read_bounded_text(raw_path, max_bytes, label):
        p = Path(str(raw_path))
        if p.is_symlink():
            raise ValueError(f"{label} must not be a symlink: {p}")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        try:
            fd = os.open(p, flags)
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc
        except OSError as exc:
            raise ValueError(f"{label} could not be opened safely: {exc}") from exc
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} is not a regular file: {p}")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} exceeds maximum size ({max_bytes} bytes)")
            with os.fdopen(fd, "rb") as fh:
                fd = -1
                raw_bytes = fh.read(max_bytes + 1)
        finally:
            if fd >= 0:
                os.close(fd)
        if len(raw_bytes) > max_bytes:
            raise ValueError(f"{label} exceeds maximum size ({max_bytes} bytes)")
        text = raw_bytes.decode("utf-8")
        if not text.strip():
            raise ValueError(f"{label} is empty: {p.name}")
        return p.name, text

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

    exe = _resolve_exe(["VPFIT_EXE"], ["vpfit", "vpfit12", "vpfit.exe"])
    if exe is None:
        raise RuntimeError(install_msg)

    if isinstance(inputs, (str, Path)):
        inputs_map = {"script": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    ion = str(opt.get("ion", "HI")).strip()
    if ion not in ("HI", "CIV", "SiIV", "MgII", "OVI"):
        raise ValueError(f"Unsupported ion {ion!r}")
    z_abs = float(opt.get("z_abs", 2.5))
    b_kms = float(opt.get("b_kms", 20.0))
    log_n = float(opt.get("log_nhi_cm2", 14.5))
    for name, val in (("z_abs", z_abs), ("b_kms", b_kms), ("log_nhi_cm2", log_n)):
        if not math.isfinite(val):
            raise ValueError(f"{name} must be finite")
    if not (0.0 <= z_abs <= 15.0):
        raise ValueError("z_abs must be in [0, 15]")
    if not (0.5 <= b_kms <= 500.0):
        raise ValueError("b_kms must be in [0.5, 500]")
    if not (10.0 <= log_n <= 23.0):
        raise ValueError("log_nhi_cm2 must be in [10, 23]")

    script_raw = inputs_map.get("script")
    if script_raw is None or not str(script_raw).strip():
        raise ValueError(
            "VPFIT execution requires an uploaded VPFIT command / f26 script "
            "(and a full VPFIT working setup with vp_setup.dat, atom.dat, and spectrum files)"
        )
    input_source, script_text = _read_bounded_text(script_raw, 8_000_000, "VPFIT input file")

    log(f"Running VPFIT executable: {exe.name}")
    with tempfile.TemporaryDirectory(prefix="cgs-vpfit-lab-") as tmp:
        sp = Path(str(script_raw))
        if sp.suffix.lower() == ".f26":
            (Path(tmp) / "vpfit.f26").write_text(script_text, encoding="utf-8")
            stdin_text = "f\n"
        else:
            (Path(tmp) / "vpfit_commands.txt").write_text(script_text, encoding="utf-8")
            stdin_text = script_text
        proc = subprocess.run(
            [str(exe)],
            cwd=tmp,
            shell=False,
            input=stdin_text,
            capture_output=True,
            text=True,
            timeout=300,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise RuntimeError(
                f"VPFIT exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        return {
            "toolkit": "vpfit",
            "executable": exe.name,
            "input_source": input_source,
            "returncode": int(proc.returncode),
            "output_lines": len(proc.stdout.splitlines()),
            "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_vpfit(ctx, inputs, options):
    ctx.progress(None, "checking and running external VPFIT binary")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("Voigt profile fitting", "vpfit", res["executable"])
    ctx.progress(0.8, "writing results")
    cols = [
        {"id": "field", "label": "Field"},
        {"id": "value", "label": "Value"},
    ]
    rows = [
        ["Executable", res["executable"]],
        ["Input source", res["input_source"]],
        ["Exit code", res["returncode"]],
        ["Output lines", res["output_lines"]],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "VPFIT execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "executable": res["executable"],
        "returncode": res["returncode"],
        "output_lines": res["output_lines"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with VPFIT directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight VPFIT lab run directly.\n\n'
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
        "    print('vpfit ok:', res['executable'])\n"
    )
