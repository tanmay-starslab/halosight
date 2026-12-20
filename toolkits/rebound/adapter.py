"""REBOUND lab adapter: symplectic N-body integration, Kozai-Lidov dynamics & MEGNO chaos.

`compute` is the whole science path and imports only stdlib, numpy, and rebound.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run rebound.Simulation symplectic/high-order N-body integration with MEGNO diagnostics."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import rebound
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'rebound'. Install the 'dyn' managed environment "
            "(or run: pip install rebound)."
        ) from exc

    try:
        rebound_version = meta.version("rebound")
    except Exception:
        rebound_version = str(getattr(rebound, "__version__", "installed"))

    preset = str(opt.get("preset", "exoplanet_resonant")).strip().lower()
    valid_presets = ("exoplanet_resonant", "kozai_lidov_triple", "binary_smbh_disk", "solar_system_giants")
    if preset not in valid_presets:
        raise ValueError(f"Unsupported preset {preset!r}; expected one of {valid_presets}")

    integrator = str(opt.get("integrator", "whfast")).strip().lower()
    if integrator not in ("whfast", "ias15", "leapfrog"):
        raise ValueError(f"Unsupported integrator {integrator!r}; expected 'whfast', 'ias15', or 'leapfrog'")

    t_end = float(opt.get("t_end_orbits", 25.0))
    dt = float(opt.get("dt_years", 0.02))
    mass_scale = float(opt.get("mass_scale", 1.0))
    enable_megno = bool(opt.get("enable_megno", True))
    softening = float(opt.get("softening", 0.0))
    n_samples = int(opt.get("n_samples", 180))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("t_end_orbits", t_end),
        ("dt_years", dt),
        ("mass_scale", mass_scale),
        ("softening", softening),
    ):
        if not math.isfinite(val):
            raise ValueError(f"REBOUND parameter {pname!r} must be finite")

    if t_end <= 0.0 or t_end > 500.0:
        raise ValueError(f"t_end_orbits ({t_end}) must be within (0, 500]")
    if dt <= 0.0 or dt > 0.5:
        raise ValueError(f"dt_years ({dt}) must be within (0, 0.5]")
    if mass_scale < 0.1 or mass_scale > 10.0:
        raise ValueError(f"mass_scale ({mass_scale}) must be within [0.1, 10.0]")
    if softening < 0.0 or softening > 0.5:
        raise ValueError(f"softening ({softening}) must be within [0.0, 0.5]")
    if n_samples < 20 or n_samples > 400:
        raise ValueError(f"n_samples ({n_samples}) must be within [20, 400]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")
    if seed < 0 or seed > 2_147_483_647:
        raise ValueError(f"seed ({seed}) must be within [0, 2147483647]")

    if isinstance(inputs, (str, Path)):
        inputs_map = {"initial_conditions": str(inputs)}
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

    def _read_confined_bytes(raw_path, allowed_exts, max_bytes, label):
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise ValueError(f"{label} path must be a non-empty valid file path")
        p = Path(raw_str)
        allowed_roots_opt = opt.get("allowed_roots")
        env_root = os.environ.get("CGS_LAB_INPUT_ROOT", "").strip()
        roots = []
        if isinstance(allowed_roots_opt, (list, tuple)):
            roots.extend(Path(str(r)).resolve() for r in allowed_roots_opt if str(r).strip())
        elif isinstance(allowed_roots_opt, str) and allowed_roots_opt.strip():
            roots.append(Path(allowed_roots_opt.strip()).resolve())
        if env_root:
            roots.append(Path(env_root).resolve())

        if not p.is_absolute() and not roots:
            cwd_res = Path.cwd().resolve()
            try:
                resolved = (cwd_res / p).resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} not found: {p}") from exc
            if not resolved.is_relative_to(cwd_res):
                raise ValueError(f"{label} path {raw_str!r} escapes working directory")
        else:
            try:
                resolved = p.resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} not found: {p}") from exc

        if roots and not any(resolved.is_relative_to(r) for r in roots):
            raise ValueError(f"{label} path {p.name!r} is outside allowed input roots")
        if not roots:
            cur = p if p.is_absolute() else (Path.cwd().resolve() / p)
            for anc in (cur, *cur.parents):
                if anc == anc.parent:
                    break
                if anc.is_symlink():
                    anc_res = anc.resolve(strict=True)
                    anc_par_res = anc.parent.resolve(strict=True)
                    if not anc_res.is_relative_to(anc_par_res):
                        raise ValueError(f"{label} symlink {anc.name!r} escapes its parent directory")

        if resolved.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {resolved.suffix!r})"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(resolved, flags)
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

        if not raw_bytes:
            raise ValueError(f"{label} {p.name!r} is empty")
        if len(raw_bytes) > max_bytes:
            raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        return resolved.name, raw_bytes

    def _parse_ic_table(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        bodies = []
        for line_no, raw_line in enumerate(raw_text.splitlines(), start=1):
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if delim_opt == "auto" and "," in line and len(line.split(",")) >= 2:
                parts = [c.strip() for c in line.split(",")]
            else:
                parts = [c.strip() for c in line.split(sep)] if sep is not None else line.split()
            parts = [p for p in parts if p != ""]
            if len(parts) < 2:
                continue
            if not bodies and header is None:
                try:
                    float(parts[1])
                    is_hdr = False
                except ValueError:
                    is_hdr = True
                if is_hdr:
                    header = [c.lower().replace("-", "_") for c in parts]
                    continue
            if header is None:
                raise ValueError("Initial conditions table must include a header row (Cartesian or orbital elements)")
            if len(parts) != len(header):
                raise ValueError(f"IC row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            if "mass" not in rmap and "m" not in rmap:
                raise ValueError("IC table header must contain 'mass' (or 'm') column")
            try:
                m_val = float(rmap.get("mass", rmap.get("m")))
                if not math.isfinite(m_val) or m_val < 0.0:
                    raise ValueError(f"Body mass on row {line_no} must be >= 0")
                name_val = str(rmap.get("name") or f"Body {len(bodies)}")
                if "vx" in rmap and "vy" in rmap and "x" in rmap and "y" in rmap:
                    entry = {
                        "mode": "cartesian",
                        "name": name_val,
                        "m": m_val,
                        "x": float(rmap["x"]),
                        "y": float(rmap["y"]),
                        "z": float(rmap.get("z", 0.0)),
                        "vx": float(rmap["vx"]),
                        "vy": float(rmap["vy"]),
                        "vz": float(rmap.get("vz", 0.0)),
                    }
                elif "a" in rmap:
                    a_val = float(rmap["a"])
                    e_val = float(rmap.get("e", 0.0))
                    if a_val < 0.0 or (len(bodies) > 0 and (a_val <= 0.0 or e_val < 0.0 or e_val >= 1.0)):
                        raise ValueError(f"Invalid orbital elements on row {line_no}: a={a_val}, e={e_val}")
                    entry = {
                        "mode": "elements",
                        "name": name_val,
                        "m": m_val,
                        "a": a_val,
                        "e": e_val,
                        "inc": math.radians(float(rmap.get("inc_deg", rmap.get("inc", 0.0)))),
                        "omega": math.radians(float(rmap.get("omega_deg", rmap.get("omega", 0.0)))),
                        "Omega": math.radians(float(rmap.get("big_omega_deg", rmap.get("Omega", 0.0)))),
                        "f": math.radians(float(rmap.get("f_deg", rmap.get("f", 0.0)))),
                    }
                else:
                    raise ValueError("IC table must have Cartesian (x, y, vx, vy) or orbital (a, e, ...) columns")
            except ValueError:
                raise
            except Exception as exc:
                raise ValueError(f"Invalid value on IC row {line_no}: {line!r}") from exc
            for k, v in entry.items():
                if isinstance(v, float) and not math.isfinite(v):
                    raise ValueError(f"IC row {line_no} column {k!r} is non-finite")
            bodies.append(entry)
        if len(bodies) < 2:
            raise ValueError(f"IC table must define at least 2 bodies (got {len(bodies)})")
        if bodies[0]["m"] <= 0.0:
            raise ValueError("Primary body (row 1) must have strictly positive mass")
        return bodies

    def _decode_utf8(raw_bytes, label):
        try:
            return raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{label} must be UTF-8 encoded text: {exc}") from exc

    def _preset_bodies(name):
        if name == "kozai_lidov_triple":
            return [
                {"mode": "elements", "name": "Host Star", "m": 1.0, "a": 0.0},
                {"mode": "elements", "name": "Inner Planet", "m": 0.00095, "a": 1.0, "e": 0.08, "inc": math.radians(5.0), "omega": math.radians(20.0), "Omega": 0.0, "f": 0.0},
                {"mode": "elements", "name": "Inclined Perturber", "m": 0.20, "a": 3.8, "e": 0.15, "inc": math.radians(72.0), "omega": math.radians(90.0), "Omega": math.radians(40.0), "f": math.radians(150.0)},
            ], 1.0 / (2.0 * math.pi), "yr"
        if name == "binary_smbh_disk":
            return [
                {"mode": "elements", "name": "SMBH Primary", "m": 1.0, "a": 0.0},
                {"mode": "elements", "name": "SMBH Secondary", "m": 0.35, "a": 0.5, "e": 0.2, "inc": 0.0, "omega": 0.0, "Omega": 0.0, "f": math.radians(180.0)},
                {"mode": "elements", "name": "Circumbinary Ring A", "m": 1.0e-5, "a": 1.8, "e": 0.05, "inc": math.radians(4.0), "omega": 0.0, "Omega": 0.0, "f": 0.0},
                {"mode": "elements", "name": "Circumbinary Ring B", "m": 1.0e-5, "a": 2.4, "e": 0.08, "inc": math.radians(6.0), "omega": math.radians(60.0), "Omega": 0.0, "f": math.radians(120.0)},
            ], 1.49099, "kyr"
        if name == "solar_system_giants":
            return [
                {"mode": "elements", "name": "Sun", "m": 1.0, "a": 0.0},
                {"mode": "elements", "name": "Jupiter", "m": 9.5479e-4, "a": 5.203, "e": 0.0489, "inc": math.radians(1.30), "omega": math.radians(273.8), "Omega": math.radians(100.5), "f": 0.0},
                {"mode": "elements", "name": "Saturn", "m": 2.8588e-4, "a": 9.537, "e": 0.0565, "inc": math.radians(2.49), "omega": math.radians(339.4), "Omega": math.radians(113.7), "f": math.radians(80.0)},
                {"mode": "elements", "name": "Uranus", "m": 4.3662e-5, "a": 19.19, "e": 0.0457, "inc": math.radians(0.77), "omega": math.radians(96.9), "Omega": math.radians(74.0), "f": math.radians(170.0)},
                {"mode": "elements", "name": "Neptune", "m": 5.1514e-5, "a": 30.07, "e": 0.0113, "inc": math.radians(1.77), "omega": math.radians(273.2), "Omega": math.radians(131.8), "f": math.radians(250.0)},
            ], 1.0 / (2.0 * math.pi), "yr"
        return [
            {"mode": "elements", "name": "Host Star", "m": 1.0, "a": 0.0},
            {"mode": "elements", "name": "Inner Super-Earth", "m": 3.0e-5, "a": 0.45, "e": 0.04, "inc": math.radians(1.2), "omega": math.radians(25.0), "Omega": 0.0, "f": 0.0},
            {"mode": "elements", "name": "Resonant Giant b", "m": 9.5e-4, "a": 1.00, "e": 0.05, "inc": math.radians(0.5), "omega": math.radians(60.0), "Omega": 0.0, "f": math.radians(120.0)},
            {"mode": "elements", "name": "Resonant Giant c", "m": 4.5e-4, "a": 1.59, "e": 0.06, "inc": math.radians(1.8), "omega": math.radians(190.0), "Omega": 0.0, "f": math.radians(240.0)},
        ], 1.0 / (2.0 * math.pi), "yr"

    ic_raw = inputs_map.get("initial_conditions")
    if ic_raw is not None and str(ic_raw).strip():
        fname, ic_bytes = _read_confined_bytes(ic_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Initial conditions table")
        bodies_spec = _parse_ic_table(_decode_utf8(ic_bytes, "Initial conditions table"))
        time_scale = 1.0 / (2.0 * math.pi)
        time_unit = "yr"
        input_source = fname
    else:
        bodies_spec, time_scale, time_unit = _preset_bodies(preset)
        input_source = f"preset:{preset}"

    for body in bodies_spec[1:]:
        body["m"] *= mass_scale

    t_end_code = t_end / time_scale
    dt_code = dt / time_scale
    if t_end_code / dt_code > 200_000.0 and integrator != "ias15":
        raise ValueError(
            f"Requested integration requires {t_end_code / dt_code:.0f} fixed steps (exceeds 200,000 cap); increase dt_years or lower t_end_orbits"
        )

    log(f"REBOUND {rebound_version}: source={input_source}, integrator={integrator}, N={len(bodies_spec)}, t_end={t_end} {time_unit}")

    sim = rebound.Simulation()
    sim.G = 1.0
    sim.integrator = integrator
    sim.dt = dt_code
    if softening > 0.0:
        sim.softening = softening

    for idx, b in enumerate(bodies_spec):
        if b["mode"] == "cartesian":
            sim.add(m=b["m"], x=b["x"], y=b["y"], z=b["z"], vx=b["vx"], vy=b["vy"], vz=b["vz"])
        elif idx == 0 or b.get("a", 0.0) == 0.0:
            sim.add(m=b["m"])
        else:
            sim.add(m=b["m"], a=b["a"], e=b["e"], inc=b["inc"], omega=b["omega"], Omega=b["Omega"], f=b["f"])

    sim.move_to_com()
    megno_active = enable_megno and integrator in ("whfast", "ias15")
    if megno_active:
        sim.init_megno(seed=seed)

    n_bodies = len(bodies_spec)
    e0 = float(sim.energy())
    l0_vec = sim.angular_momentum()
    l0 = math.sqrt(sum(float(c) ** 2 for c in l0_vec))
    e_denom = max(abs(e0), 1.0e-12)
    l_denom = max(abs(l0), 1.0e-12)

    times = []
    rel_e_err = []
    rel_l_err = []
    megno_series = []
    traj = [{"name": b["name"], "mass": b["m"], "x": [], "y": [], "z": [], "e_series": [], "inc_deg_series": [], "a_series": []} for b in bodies_spec]

    def _record():
        t_phys = float(sim.t) * time_scale
        en = float(sim.energy())
        lv = sim.angular_momentum()
        ln = math.sqrt(sum(float(c) ** 2 for c in lv))
        re = fin((en - e0) / e_denom)
        rl = fin((ln - l0) / l_denom)
        times.append(round(t_phys, 5))
        rel_e_err.append(re)
        rel_l_err.append(rl)
        if megno_active and float(sim.t) > 1.0e-12:
            raw_ym = fin(sim.megno())
            if raw_ym is None:
                megno_series.append(None)
            else:
                ym = max(-100.0, min(500.0, raw_ym))
                megno_series.append(round(ym, 5))
        elif megno_active:
            megno_series.append(0.0)
        else:
            megno_series.append(None)
        for i in range(n_bodies):
            p = sim.particles[i]
            traj[i]["x"].append(fin(p.x))
            traj[i]["y"].append(fin(p.y))
            traj[i]["z"].append(fin(p.z))
        orbits = sim.orbits(jacobi_masses=True)
        for i in range(1, n_bodies):
            o = orbits[i - 1]
            e_val = fin(o.e)
            inc_val = fin(o.inc)
            traj[i]["a_series"].append(fin(o.a))
            traj[i]["e_series"].append(max(0.0, e_val) if e_val is not None else None)
            traj[i]["inc_deg_series"].append(round(math.degrees(inc_val), 4) if inc_val is not None else None)

    _record()
    for k in range(1, n_samples):
        t_target = (t_end_code * k) / (n_samples - 1)
        if integrator == "ias15":
            sim.integrate(t_target)
        else:
            sim.integrate(t_target, exact_finish_time=0)
        _record()

    if any(v is None for v in rel_e_err) or not rel_e_err:
        max_rel_e = None
        rms_rel_e = None
    else:
        max_rel_e = max(abs(v) for v in rel_e_err)
        rms_rel_e = math.sqrt(sum(v * v for v in rel_e_err) / len(rel_e_err))

    if any(v is None for v in rel_l_err) or not rel_l_err:
        max_rel_l = None
    else:
        max_rel_l = max(abs(v) for v in rel_l_err)

    if not enable_megno:
        megno_final = None
        chaos_regime = "Disabled"
        lyapunov_time = None
    elif not megno_active:
        megno_final = None
        chaos_regime = "Unsupported (leapfrog)"
        lyapunov_time = None
    else:
        megno_final = megno_series[-1] if megno_series else None
        if megno_final is None:
            chaos_regime = "Non-finite (diverged)"
            lyapunov_time = None
        elif megno_final > 2.6:
            chaos_regime = "Chaotic"
            lyapunov_time = round(t_end / (2.0 * max(megno_final, 1.0e-6)), 4)
        elif megno_final < 1.5:
            chaos_regime = "Periodic / Resonant"
            lyapunov_time = None
        else:
            chaos_regime = "Quasi-Periodic (Regular)"
            lyapunov_time = None

    body_summaries = []
    for i, tr in enumerate(traj):
        if i == 0:
            body_summaries.append({
                "name": tr["name"],
                "mass": tr["mass"],
                "final_a": None,
                "final_e": None,
                "e_max": None,
                "final_inc_deg": None,
                "inc_max_deg": None,
            })
        else:
            last_a = tr["a_series"][-1] if tr["a_series"] else None
            last_e = tr["e_series"][-1] if tr["e_series"] else None
            last_inc = tr["inc_deg_series"][-1] if tr["inc_deg_series"] else None
            e_vals = [v for v in tr["e_series"] if v is not None]
            inc_vals = [v for v in tr["inc_deg_series"] if v is not None]
            body_summaries.append({
                "name": tr["name"],
                "mass": tr["mass"],
                "final_a": round(last_a, 5) if last_a is not None else None,
                "final_e": round(last_e, 5) if last_e is not None else None,
                "e_max": round(max(e_vals), 5) if e_vals else None,
                "final_inc_deg": round(last_inc, 3) if last_inc is not None else None,
                "inc_max_deg": round(max(inc_vals), 3) if inc_vals else None,
            })

    if _plot_data is not None:
        _plot_data["times"] = times
        _plot_data["time_unit"] = time_unit
        _plot_data["rel_e_err"] = rel_e_err
        _plot_data["megno_series"] = megno_series
        _plot_data["traj"] = traj

    return {
        "rebound_version": rebound_version,
        "input_source": input_source,
        "integrator": integrator,
        "t_end": t_end,
        "time_unit": time_unit,
        "n_bodies": n_bodies,
        "total_steps": int(getattr(sim, "steps_done", 0) or round(t_end_code / dt_code)),
        "max_rel_energy_error": fin(max_rel_e) if max_rel_e is not None else None,
        "rms_rel_energy_error": fin(rms_rel_e) if rms_rel_e is not None else None,
        "max_rel_angmom_error": fin(max_rel_l) if max_rel_l is not None else None,
        "megno_final": megno_final if megno_active else None,
        "chaos_regime": chaos_regime,
        "lyapunov_time": lyapunov_time,
        "bodies": body_summaries,
        "times_sample": times[::max(1, len(times) // 40)],
        "megno_sample": megno_series[::max(1, len(megno_series) // 40)],
    }


def _figure(res, png_path, plot_data=None):
    """Plot 2D orbital trajectories, relative energy conservation, and MEGNO Y(t)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else {}
    traj = src.get("traj") or []
    times = np.asarray(src.get("times", []), dtype=float)
    rel_e = np.asarray(src.get("rel_e_err", []), dtype=float)
    megno = np.asarray(src.get("megno_series", []), dtype=float)
    t_unit = src.get("time_unit", res.get("time_unit", "yr"))

    fig, (ax0, ax1, ax2) = plt.subplots(1, 3, figsize=(12.4, 3.8), dpi=120)
    colors = ["#0f172a", "#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"]
    for i, tr in enumerate(traj):
        col = colors[i % len(colors)]
        if i == 0:
            ax0.plot(tr["x"][-1:], tr["y"][-1:], marker="*", ms=9, color=col, label=tr["name"])
        else:
            ax0.plot(tr["x"], tr["y"], lw=1.1, color=col, label=tr["name"])
    ax0.set_aspect("equal", adjustable="datalim")
    ax0.set_xlabel("x (code length / AU)")
    ax0.set_ylabel("y (code length / AU)")
    ax0.set_title(f"REBOUND Orbits ({res['integrator'].upper()})")
    ax0.legend(frameon=False, fontsize=7)

    if times.size:
        finite_e = np.isfinite(rel_e)
        if np.any(finite_e):
            ax1.semilogy(times[finite_e], np.maximum(np.abs(rel_e[finite_e]), 1.0e-16), color="#1d4ed8", lw=1.3)
    ax1.set_xlabel(f"Time ({t_unit})")
    ax1.set_ylabel(r"$|\Delta E / E_0|$")
    max_e_str = f"{res['max_rel_energy_error']:.1e}" if res["max_rel_energy_error"] is not None else "non-finite"
    ax1.set_title(f"Energy Conservation (max={max_e_str})")

    if times.size and megno.size:
        finite_m = np.isfinite(megno)
        if np.any(finite_m):
            ax2.plot(times[finite_m], megno[finite_m], color="#dc2626", lw=1.4, label="MEGNO <Y(t)>")
        ax2.axhline(2.0, color="#64748b", ls="--", lw=1.0, label="Regular (Y=2)")
    ax2.set_xlabel(f"Time ({t_unit})")
    ax2.set_ylabel("MEGNO Y(t)")
    ax2.set_title(f"Chaos: {res['chaos_regime']}")
    ax2.legend(frameon=False, fontsize=8)

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def integrate(ctx, inputs, options):
    ctx.progress(None, f"running REBOUND {options['integrator'].upper()} N-body simulation")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("symplectic N-body integration", "rebound", res["rebound_version"], module="rebound")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Integrator", res["integrator"], ""],
        ["Input source", res["input_source"], ""],
        ["N bodies", res["n_bodies"], ""],
        ["Integration span", res["t_end"], res["time_unit"]],
        ["Max |dE/E0|", res["max_rel_energy_error"], ""],
        ["RMS |dE/E0|", res["rms_rel_energy_error"], ""],
        ["Max |dL/L0|", res["max_rel_angmom_error"], ""],
        ["Final MEGNO", res["megno_final"], ""],
        ["Chaos regime", res["chaos_regime"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "REBOUND conservation & chaos summary")

    body_cols = [
        {"id": "name", "label": "Body"},
        {"id": "mass", "label": "Mass"},
        {"id": "final_a", "label": "Final a"},
        {"id": "final_e", "label": "Final e"},
        {"id": "e_max", "label": "Max e"},
        {"id": "final_inc_deg", "label": "Final inc", "unit": "deg"},
        {"id": "inc_max_deg", "label": "Max inc", "unit": "deg"},
    ]
    rel = ctx.write_json("bodies.json", _table(body_cols, [[r[c["id"]] for c in body_cols] for r in res["bodies"]]))
    ctx.artifact("table", rel, "N-body final osculating orbital elements")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting REBOUND orbits, energy error & MEGNO")
        try:
            _figure(res, ctx.out_dir / "orbits.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/orbits.png", "REBOUND orbits & MEGNO diagnostics")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "rebound_version": res["rebound_version"],
        "integrator": res["integrator"],
        "n_bodies": res["n_bodies"],
        "max_rel_energy_error": res["max_rel_energy_error"],
        "megno_final": res["megno_final"],
        "chaos_regime": res["chaos_regime"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with rebound directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight REBOUND lab run with rebound directly.\n\n'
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
        "    print('max_dE =', res['max_rel_energy_error'], 'MEGNO =', res['megno_final'])\n"
    )
