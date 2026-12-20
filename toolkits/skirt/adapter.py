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
    import stat
    import subprocess
    import tempfile
    from pathlib import Path

    skirt_install_msg = (
        "needs skirt, not installed (also checked radmc3d). Official install: "
        "build SKIRT 9 from source (https://skirt.ugent.be/ or https://github.com/SKIRT/SKIRT9) "
        "or build RADMC-3D from source (https://www.ita.uni-heidelberg.de/~dullemond/software/radmc-3d/) "
        "and set SKIRT_EXE or RADMC3D_EXE (or add `skirt` / `radmc3d` to PATH). Docs: https://skirt.ugent.be/"
    )
    radmc_install_msg = (
        "needs radmc3d, not installed. Official install: "
        "build RADMC-3D from source (https://www.ita.uni-heidelberg.de/~dullemond/software/radmc-3d/) "
        "and set RADMC3D_EXE or add `radmc3d` to PATH. "
        "Docs: https://www.ita.uni-heidelberg.de/~dullemond/software/radmc-3d/"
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
    if not (0.0 <= inc_deg <= 90.0):
        raise ValueError("inclination_deg must be in [0, 90]")
    if not (3.0 <= log_mdust <= 11.0):
        raise ValueError("log10_mdust_msun must be in [3, 11]")
    if not (1000 <= n_photons <= 10_000_000):
        raise ValueError("n_photons must be in [1000, 10000000]")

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
        input_source, cfg_text = _read_bounded_text(cfg_raw, 16_000_000, "Config file")

    selected = "skirt" if skirt_exe is not None else "radmc3d"
    exe = skirt_exe if selected == "skirt" else radmc_exe
    if selected == "skirt" and cfg_text is None:
        raise ValueError(
            "SKIRT execution requires an uploaded .ski parameter file "
            "(leave engine='radmc3d' or upload a valid SKIRT 9 .ski configuration)"
        )

    log(f"Running {selected} executable: {exe.name}")

    with tempfile.TemporaryDirectory(prefix="cgs-skirt-lab-") as tmp:
        tmp_dir = Path(tmp)
        if selected == "skirt":
            ski_path = tmp_dir / "halosight.ski"
            ski_path.write_text(cfg_text, encoding="utf-8")
            cmds = [[str(exe), "halosight.ski"]]
        else:
            if cfg_text is not None:
                (tmp_dir / "radmc3d.inp").write_text(cfg_text, encoding="utf-8")
                cmds = [[str(exe), "sed", "incl", f"{inc_deg:.2f}"]]
            else:
                box_half_cm = 1.495978707e15  # 100 AU
                vol_cm3 = (2.0 * box_half_cm) ** 3
                rho_cgs = ((10.0 ** log_mdust) * 1.98847e33) / vol_cm3
                (tmp_dir / "radmc3d.inp").write_text(
                    f"nphot = {n_photons}\nincl_dust = 1\nistar_sphere = 0\n",
                    encoding="utf-8",
                )
                (tmp_dir / "amr_grid.inp").write_text(
                    "1\n0\n0\n0\n1 1 1\n1 1 1\n"
                    f"{-box_half_cm:.9e} {box_half_cm:.9e}\n"
                    f"{-box_half_cm:.9e} {box_half_cm:.9e}\n"
                    f"{-box_half_cm:.9e} {box_half_cm:.9e}\n",
                    encoding="utf-8",
                )
                (tmp_dir / "wavelength_micron.inp").write_text(
                    "5\n0.1\n1.0\n10.0\n100.0\n1000.0\n",
                    encoding="utf-8",
                )
                (tmp_dir / "stars.inp").write_text(
                    "2\n1 5\n6.96e10 1.989e33 0.0 0.0 0.0\n"
                    "0.1\n1.0\n10.0\n100.0\n1000.0\n-5800.0\n",
                    encoding="utf-8",
                )
                (tmp_dir / "dustopac.inp").write_text(
                    "2\n1\n"
                    "===============================================================================\n"
                    "1\n0\nsilicate\n"
                    "-------------------------------------------------------------------------------\n",
                    encoding="utf-8",
                )
                (tmp_dir / "dustkappa_silicate.inp").write_text(
                    "1\n5\n0.1 10000.0 2000.0\n1.0 1000.0 200.0\n"
                    "10.0 300.0 20.0\n100.0 20.0 1.0\n1000.0 1.0 0.01\n",
                    encoding="utf-8",
                )
                (tmp_dir / "dust_density.inp").write_text(
                    f"1\n1\n1\n{rho_cgs:.6e}\n",
                    encoding="utf-8",
                )
                cmds = [[str(exe), "mctherm"], [str(exe), "sed", "incl", f"{inc_deg:.2f}"]]

        all_stdout_lines = []
        last_rc = 0
        for cmd in cmds:
            proc = subprocess.run(
                cmd,
                cwd=tmp,
                shell=False,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=600,
            )
            last_rc = int(proc.returncode)
            all_stdout_lines.extend(proc.stdout.splitlines())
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
            "returncode": last_rc,
            "output_lines": len(all_stdout_lines),
            "stdout_tail": "\n".join(all_stdout_lines[-20:]),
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
