"""THOR lab adapter: strict external-binary preflight and execution via THOR_EXE / thor.

`compute` uses only Python stdlib and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute external THOR binary, or fail honestly when not installed."""
    import math
    import os
    import shutil
    import stat
    import subprocess
    import tempfile
    from pathlib import Path

    install_msg = (
        "needs thor, not installed. Official install: "
        "build THOR from source (`git clone https://github.com/cbyrohl/thor`) "
        "and set THOR_EXE or add `thor` to PATH. Docs: https://github.com/cbyrohl/thor"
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

    exe = _resolve_exe(["THOR_EXE"], ["thor", "THOR", "thor.exe", "THOR.exe"])
    if exe is None:
        raise RuntimeError(install_msg)

    line = str(opt.get("line", "lya")).strip().lower()
    if line not in ("lya", "mgii", "civ"):
        raise ValueError(f"Unsupported line {line!r}; expected lya, mgii, or civ")
    log_n = float(opt.get("log10_column_density_cm2", 19.2))
    v_exp = float(opt.get("v_exp_kms", 200.0))
    n_photons = int(opt.get("n_photons", 1000))
    if not math.isfinite(log_n) or not math.isfinite(v_exp):
        raise ValueError("log10_column_density_cm2 and v_exp_kms must be finite")
    if not (12.0 <= log_n <= 23.0):
        raise ValueError("log10_column_density_cm2 must be in [12, 23]")
    if not (-1500.0 <= v_exp <= 1500.0):
        raise ValueError("v_exp_kms must be in [-1500, 1500]")
    if not (100 <= n_photons <= 10_000_000):
        raise ValueError("n_photons must be in [100, 10000000]")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"config": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    cfg_raw = inputs_map.get("config")
    if cfg_raw is not None and str(cfg_raw).strip():
        input_source, cfg_text = _read_bounded_text(cfg_raw, 8_000_000, "THOR config file")
    else:
        cfg_text = (
            "[THOR]\n"
            f"line = {line}\n"
            f"log10_column_density_cm2 = {log_n:.4f}\n"
            f"v_exp_kms = {v_exp:.3f}\n"
            f"n_photons = {n_photons}\n"
        )
        input_source = "generated"

    log(f"Running THOR executable: {exe.name}")
    with tempfile.TemporaryDirectory(prefix="cgs-thor-lab-") as tmp:
        ini_path = Path(tmp) / "thor_params.ini"
        ini_path.write_text(cfg_text, encoding="utf-8")
        proc = subprocess.run(
            [str(exe), "thor_params.ini"],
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
                f"THOR exited with code {proc.returncode}: {' | '.join(detail)}"
            )
        return {
            "toolkit": "thor",
            "backend": "thor_cli",
            "executable": exe.name,
            "input_source": input_source,
            "returncode": int(proc.returncode),
            "output_lines": len(proc.stdout.splitlines()),
            "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_thor(ctx, inputs, options):
    ctx.progress(None, "checking and running external THOR binary/package")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("Voronoi resonant-line MCRT", res["backend"], res["executable"])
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
    ctx.artifact("table", rel, "THOR execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "backend": res["backend"],
        "executable": res["executable"],
        "returncode": res["returncode"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with THOR directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight THOR lab run directly.\n\n'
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
        "    print('thor ok:', res['executable'])\n"
    )
