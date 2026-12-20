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
    import stat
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
        "to PYTHONPATH for `athena_read`. Docs: https://www.athena-astro.org/"
    )

    def _validate_input_file(raw_path, max_bytes, label):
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
            if st.st_size <= 0:
                raise ValueError(f"{label} is empty: {p.name}")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} exceeds maximum size ({max_bytes} bytes)")
        finally:
            os.close(fd)
        return p.resolve(strict=True)

    def _read_bounded_text(raw_path, max_bytes, label):
        p = _validate_input_file(raw_path, max_bytes, label)
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(p, flags)
        try:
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

    engine_req = str(opt.get("engine", "auto")).strip().lower()
    if engine_req not in ("auto", "athena", "athena_read"):
        raise ValueError(f"Unsupported engine {engine_req!r}; expected auto, athena, or athena_read")

    problem = str(opt.get("problem", "orszag_tang")).strip().lower()
    if problem not in ("orszag_tang", "blast", "sod", "kh"):
        raise ValueError(f"Unsupported problem {problem!r}")
    nx1 = int(opt.get("nx1", 64))
    tlim = float(opt.get("tlim", 0.5))
    if not (16 <= nx1 <= 2048):
        raise ValueError("nx1 must be in [16, 2048]")
    if not math.isfinite(tlim) or not (0.01 <= tlim <= 100.0):
        raise ValueError("tlim must be finite and in [0.01, 100.0]")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"input_file": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    in_raw = inputs_map.get("input_file")
    in_path = None
    if in_raw is not None and str(in_raw).strip():
        in_path = _validate_input_file(in_raw, 256_000_000, "Athena++ input file")

    is_hdf5 = in_path is not None and in_path.suffix.lower() in (".athdf", ".hdf5", ".h5")

    athena_read_mod = None
    if engine_req in ("auto", "athena_read") and (is_hdf5 or engine_req == "athena_read"):
        try:
            import athena_read as athena_read_mod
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
        raw_vars = data.get("VariableNames")
        if raw_vars is None:
            var_names = []
        else:
            var_names = [
                v.decode("utf-8", "replace") if isinstance(v, (bytes, bytearray)) else str(v)
                for v in raw_vars
            ]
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
        input_source, athinput_text = _read_bounded_text(in_raw, 256_000_000, "Athena++ athinput file")
    else:
        dt_out = max(tlim / 10.0, 1e-4)
        if problem == "orszag_tang":
            athinput_text = (
                "<comment>\n"
                "problem = orszag_tang (requires Athena++ compiled with --prob=orszag_tang)\n\n"
                "<job>\n"
                "problem_id = OrszagTang\n\n"
                "<output1>\n"
                "file_type = hst\n"
                f"dt = {dt_out:.6g}\n\n"
                "<time>\n"
                "cfl_number = 0.3\n"
                "nlim = -1\n"
                f"tlim = {tlim:.6g}\n"
                "integrator = vl2\n"
                "xorder = 2\n"
                "ncycle_out = 10\n\n"
                "<mesh>\n"
                f"nx1 = {nx1}\n"
                "x1min = 0.0\n"
                "x1max = 6.283185307179586\n"
                "ix1_bc = periodic\n"
                "ox1_bc = periodic\n"
                f"nx2 = {nx1}\n"
                "x2min = 0.0\n"
                "x2max = 6.283185307179586\n"
                "ix2_bc = periodic\n"
                "ox2_bc = periodic\n"
                "nx3 = 1\n"
                "x3min = -0.5\n"
                "x3max = 0.5\n"
                "ix3_bc = periodic\n"
                "ox3_bc = periodic\n\n"
                "<hydro>\n"
                "gamma = 1.666666666666667\n"
                "iso_sound_speed = 1.0\n"
            )
        elif problem == "blast":
            athinput_text = (
                "<comment>\n"
                "problem = blast (requires Athena++ compiled with --prob=blast)\n\n"
                "<job>\n"
                "problem_id = Blast\n\n"
                "<output1>\n"
                "file_type = hst\n"
                f"dt = {dt_out:.6g}\n\n"
                "<time>\n"
                "cfl_number = 0.3\n"
                "nlim = -1\n"
                f"tlim = {tlim:.6g}\n"
                "integrator = vl2\n"
                "xorder = 2\n"
                "ncycle_out = 10\n\n"
                "<mesh>\n"
                f"nx1 = {nx1}\n"
                "x1min = -0.5\n"
                "x1max = 0.5\n"
                "ix1_bc = periodic\n"
                "ox1_bc = periodic\n"
                f"nx2 = {nx1}\n"
                "x2min = -0.5\n"
                "x2max = 0.5\n"
                "ix2_bc = periodic\n"
                "ox2_bc = periodic\n"
                "nx3 = 1\n"
                "x3min = -0.5\n"
                "x3max = 0.5\n"
                "ix3_bc = periodic\n"
                "ox3_bc = periodic\n\n"
                "<hydro>\n"
                "gamma = 1.666666666666667\n\n"
                "<problem>\n"
                "pamb = 0.1\n"
                "prat = 100.0\n"
                "radius = 0.1\n"
                "b0 = 1.0\n"
                "angle = 45.0\n"
            )
        elif problem == "sod":
            athinput_text = (
                "<comment>\n"
                "problem = sod (requires Athena++ compiled with --prob=shock_tube)\n\n"
                "<job>\n"
                "problem_id = Sod\n\n"
                "<output1>\n"
                "file_type = hst\n"
                f"dt = {dt_out:.6g}\n\n"
                "<time>\n"
                "cfl_number = 0.4\n"
                "nlim = -1\n"
                f"tlim = {tlim:.6g}\n"
                "integrator = vl2\n"
                "xorder = 2\n"
                "ncycle_out = 10\n\n"
                "<mesh>\n"
                f"nx1 = {nx1}\n"
                "x1min = -0.5\n"
                "x1max = 0.5\n"
                "ix1_bc = outflow\n"
                "ox1_bc = outflow\n"
                "nx2 = 1\n"
                "x2min = -0.5\n"
                "x2max = 0.5\n"
                "ix2_bc = periodic\n"
                "ox2_bc = periodic\n"
                "nx3 = 1\n"
                "x3min = -0.5\n"
                "x3max = 0.5\n"
                "ix3_bc = periodic\n"
                "ox3_bc = periodic\n\n"
                "<hydro>\n"
                "gamma = 1.4\n\n"
                "<problem>\n"
                "shock_dir = 1\n"
                "xshock = 0.0\n"
                "dl = 1.0\n"
                "pl = 1.0\n"
                "ul = 0.0\n"
                "dr = 0.125\n"
                "pr = 0.1\n"
                "ur = 0.0\n"
            )
        else:
            athinput_text = (
                "<comment>\n"
                "problem = kh (requires Athena++ compiled with --prob=kh)\n\n"
                "<job>\n"
                "problem_id = KH\n\n"
                "<output1>\n"
                "file_type = hst\n"
                f"dt = {dt_out:.6g}\n\n"
                "<time>\n"
                "cfl_number = 0.3\n"
                "nlim = -1\n"
                f"tlim = {tlim:.6g}\n"
                "integrator = vl2\n"
                "xorder = 2\n"
                "ncycle_out = 10\n\n"
                "<mesh>\n"
                f"nx1 = {nx1}\n"
                "x1min = -0.5\n"
                "x1max = 0.5\n"
                "ix1_bc = periodic\n"
                "ox1_bc = periodic\n"
                f"nx2 = {nx1}\n"
                "x2min = -0.5\n"
                "x2max = 0.5\n"
                "ix2_bc = periodic\n"
                "ox2_bc = periodic\n"
                "nx3 = 1\n"
                "x3min = -0.5\n"
                "x3max = 0.5\n"
                "ix3_bc = periodic\n"
                "ox3_bc = periodic\n\n"
                "<hydro>\n"
                "gamma = 1.666666666666667\n\n"
                "<problem>\n"
                "iprob = 1\n"
                "amp = 0.01\n"
                "drat = 2.0\n"
                "vflow = 0.5\n"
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
