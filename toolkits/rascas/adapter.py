"""RASCAS / COLT lab adapter: strict external-binary preflight and execution.

`compute` uses only Python stdlib and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print):
    """Execute external RASCAS or COLT binary, or fail honestly when not installed."""
    import math
    import os
    import shutil
    import stat
    import subprocess
    import tempfile
    from pathlib import Path

    rascas_install_msg = (
        "needs rascas, not installed (also checked colt). Official install: "
        "build RASCAS from source (`git clone https://git-cral.univ-lyon1.fr/rascas/rascas`) "
        "or COLT (`git clone https://bitbucket.org/aaron_smith/colt`) and set RASCAS_EXE or COLT_EXE. "
        "Docs: https://rascas.readthedocs.io/ and https://colt.readthedocs.io/"
    )
    colt_install_msg = (
        "needs colt, not installed. Official install: "
        "build COLT from source (`git clone https://bitbucket.org/aaron_smith/colt`) and set COLT_EXE or add `colt` to PATH. "
        "Docs: https://colt.readthedocs.io/"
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

    engine_req = str(opt.get("engine", "auto")).strip().lower()
    if engine_req not in ("auto", "rascas", "colt"):
        raise ValueError(f"Unsupported engine {engine_req!r}; expected auto, rascas, or colt")

    rascas_exe = _resolve_exe(["RASCAS_EXE"], ["rascas", "RASCAS", "rascas.exe", "RASCAS.exe"]) if engine_req in ("auto", "rascas") else None
    colt_exe = _resolve_exe(["COLT_EXE"], ["colt", "COLT", "colt.exe", "COLT.exe"]) if engine_req in ("auto", "colt") else None

    if engine_req == "colt" and colt_exe is None:
        raise RuntimeError(colt_install_msg)
    if engine_req == "rascas" and rascas_exe is None:
        raise RuntimeError(rascas_install_msg)
    if rascas_exe is None and colt_exe is None:
        raise RuntimeError(rascas_install_msg)

    line = str(opt.get("line", "lya")).strip().lower()
    if line not in ("lya", "mgii", "civ"):
        raise ValueError(f"Unsupported line {line!r}; expected lya, mgii, or civ")
    redshift = float(opt.get("redshift", 2.35))
    n_photons = int(opt.get("n_photons", 2000))
    if not math.isfinite(redshift) or not (0.0 <= redshift <= 15.0):
        raise ValueError("redshift must be finite and in [0, 15]")
    if not (100 <= n_photons <= 10_000_000):
        raise ValueError("n_photons must be in [100, 10000000]")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"config": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    selected = "rascas" if rascas_exe is not None else "colt"
    exe = rascas_exe if selected == "rascas" else colt_exe

    cfg_raw = inputs_map.get("config")
    if cfg_raw is None or not str(cfg_raw).strip():
        raise ValueError(
            f"{selected.upper()} execution requires an uploaded configuration file "
            "(params_RASCAS.cfg for RASCAS or YAML config for COLT referencing simulation IC/mesh paths)"
        )
    input_source, cfg_text = _read_bounded_text(cfg_raw, 8_000_000, "Config file")

    log(f"Running {selected} executable: {exe.name}")

    with tempfile.TemporaryDirectory(prefix="cgs-rascas-lab-") as tmp:
        cfg_name = "params_RASCAS.cfg" if selected == "rascas" else "colt_config.yaml"
        (Path(tmp) / cfg_name).write_text(cfg_text, encoding="utf-8")
        proc = subprocess.run(
            [str(exe), cfg_name],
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
            "toolkit": "rascas",
            "engine": selected,
            "executable": exe.name,
            "input_source": input_source,
            "returncode": int(proc.returncode),
            "output_lines": len(proc.stdout.splitlines()),
            "stdout_tail": "\n".join(proc.stdout.splitlines()[-20:]),
        }


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_rascas(ctx, inputs, options):
    ctx.progress(None, "checking and running external RASCAS / COLT binary")
    res = compute(inputs, options, log=ctx.log)
    ctx.engine("resonant-line MCRT", res["engine"], res["executable"])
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
    ctx.artifact("table", rel, "RASCAS / COLT execution summary")
    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")
    ctx.progress(1.0, "done")
    return {
        "engine": res["engine"],
        "executable": res["executable"],
        "returncode": res["returncode"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with RASCAS / COLT directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight RASCAS / COLT lab run directly.\n\n'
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
