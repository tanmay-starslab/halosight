"""AGAMA lab adapter: strict preflight and action-angle galaxy modeling via Python agama.

`compute` uses only Python stdlib (plus static `import agama` and `import numpy` when
installed) and embeds verbatim into exported `run.py` scripts.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream Python agama potential/DF/orbit sampling, or fail honestly when missing."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    import stat
    from pathlib import Path

    install_msg = (
        "needs agama, not installed. Official install: `pip install agama` "
        "(building from source requires a C++ compiler and GSL >= 2.0, or install via "
        "conda-forge / https://github.com/GalacticDynamics-Oxford/Agama). "
        "Docs: https://github.com/GalacticDynamics-Oxford/Agama"
    )

    df_kind = str(opt.get("df_kind", "quasi_isothermal")).strip().lower()
    if df_kind not in ("quasi_isothermal", "double_power_law"):
        raise ValueError(
            f"Unsupported df_kind {df_kind!r}; expected 'quasi_isothermal' or 'double_power_law'"
        )

    bulge_mass = float(opt.get("bulge_mass_msun", 9.0e9))
    bulge_scale = float(opt.get("bulge_scale_kpc", 0.7))
    disk_mass = float(opt.get("disk_mass_msun", 5.5e10))
    disk_scale_r = float(opt.get("disk_scale_r_kpc", 3.0))
    disk_scale_z = float(opt.get("disk_scale_z_kpc", 0.35))
    halo_mass = float(opt.get("halo_mass_msun", 1.1e12))
    halo_scale = float(opt.get("halo_scale_kpc", 18.0))
    r_min = float(opt.get("r_min_kpc", 0.5))
    r_max = float(opt.get("r_max_kpc", 30.0))
    n_radial = int(opt.get("n_radial", 48))
    n_particles = int(opt.get("n_particles", 256))
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("bulge_mass_msun", bulge_mass),
        ("bulge_scale_kpc", bulge_scale),
        ("disk_mass_msun", disk_mass),
        ("disk_scale_r_kpc", disk_scale_r),
        ("disk_scale_z_kpc", disk_scale_z),
        ("halo_mass_msun", halo_mass),
        ("halo_scale_kpc", halo_scale),
        ("r_min_kpc", r_min),
        ("r_max_kpc", r_max),
    ):
        if not math.isfinite(val):
            raise ValueError(f"agama parameter {pname!r} must be finite")

    if not (0.0 <= bulge_mass <= 1.0e13):
        raise ValueError("bulge_mass_msun must be in [0, 1e13]")
    if not (0.05 <= bulge_scale <= 50.0):
        raise ValueError("bulge_scale_kpc must be in [0.05, 50]")
    if not (0.0 <= disk_mass <= 1.0e13):
        raise ValueError("disk_mass_msun must be in [0, 1e13]")
    if not (0.2 <= disk_scale_r <= 40.0):
        raise ValueError("disk_scale_r_kpc must be in [0.2, 40]")
    if not (0.02 <= disk_scale_z <= 10.0):
        raise ValueError("disk_scale_z_kpc must be in [0.02, 10]")
    if not (1.0e7 <= halo_mass <= 1.0e15):
        raise ValueError("halo_mass_msun must be in [1e7, 1e15]")
    if not (0.5 <= halo_scale <= 500.0):
        raise ValueError("halo_scale_kpc must be in [0.5, 500]")
    if not (0.1 <= r_min <= 10.0):
        raise ValueError("r_min_kpc must be in [0.1, 10]")
    if not (2.0 <= r_max <= 200.0) or r_max <= r_min:
        raise ValueError("r_max_kpc must be in [2, 200] and > r_min_kpc")
    if not (16 <= n_radial <= 160):
        raise ValueError("n_radial must be in [16, 160]")
    if not (32 <= n_particles <= 4000):
        raise ValueError("n_particles must be in [32, 4000]")
    if not (1 <= seed <= 2_147_483_647):
        raise ValueError(
            "seed must be in [1, 2147483647] (AGAMA treats setRandomSeed(0) as non-deterministic time seeding)"
        )
    if df_kind == "quasi_isothermal" and disk_mass <= 0.0:
        raise ValueError("quasi_isothermal distribution function requires disk_mass_msun > 0")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import agama
    except ImportError as exc:
        raise RuntimeError(install_msg) from exc

    import numpy as np

    try:
        agama_version = meta.version("agama")
    except Exception:
        agama_version = str(getattr(agama, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"potential_ini": str(inputs)}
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

    def _confine_and_stat(raw_path, allowed_exts, max_bytes, label):
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise ValueError(f"{label} path must be a non-empty valid file path")
        p = Path(raw_str)
        if p.name in ("", ".", ".."):
            raise ValueError(f"{label} path {raw_str!r} must name a regular file")
        env_root = os.environ.get("CGS_LAB_INPUT_ROOT", "").strip()
        roots = []
        if env_root:
            for part in env_root.split(os.pathsep):
                if part.strip():
                    roots.append(Path(part.strip()).resolve())
        else:
            allowed_roots_opt = opt.get("allowed_roots")
            if isinstance(allowed_roots_opt, (list, tuple)):
                roots.extend(Path(str(r)).resolve() for r in allowed_roots_opt if str(r).strip())
            elif isinstance(allowed_roots_opt, str) and allowed_roots_opt.strip():
                roots.append(Path(allowed_roots_opt.strip()).resolve())

        cwd_res = Path.cwd().resolve()
        candidate = p if p.is_absolute() else (cwd_res / p)
        try:
            parent_res = candidate.parent.resolve(strict=True)
        except OSError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc

        open_target = parent_res / candidate.name
        effective_roots = roots if roots else [cwd_res]
        if not any(open_target.is_relative_to(r) for r in effective_roots):
            raise ValueError(f"{label} path {p.name!r} is outside allowed input roots")

        if open_target.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)}"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(open_target, flags)
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc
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
        finally:
            os.close(fd)
        return open_target

    agama.setUnits(mass=1.0, length=1.0, velocity=1.0)
    ini_raw = inputs_map.get("potential_ini")
    if ini_raw is not None and str(ini_raw).strip():
        ini_path = _confine_and_stat(ini_raw, {".ini", ".cfg", ".txt"}, 4_000_000, "Agama INI potential")
        pot = agama.Potential(file=str(ini_path))
        potential_source = ini_path.name
    else:
        pot_bulge = agama.Potential(type="Hernquist", mass=bulge_mass, scaleRadius=bulge_scale)
        pot_disk = agama.Potential(
            type="MiyamotoNagai",
            mass=disk_mass,
            scaleRadius=disk_scale_r,
            scaleHeight=disk_scale_z,
        )
        pot_halo = agama.Potential(type="NFW", mass=halo_mass, scaleRadius=halo_scale)
        pot = agama.Potential(pot_bulge, pot_disk, pot_halo)
        potential_source = "analytic_3comp"

    af = agama.ActionFinder(pot)
    if df_kind == "quasi_isothermal":
        sigma0 = disk_mass / (2.0 * math.pi * disk_scale_r * disk_scale_r)
        df = agama.DistributionFunction(
            type="QuasiIsothermal",
            potential=pot,
            Sigma0=sigma0,
            Rdisk=disk_scale_r,
            sigmar0=95.0,
            sigmaz0=55.0,
            Rsigmar=7.5,
            Rsigmaz=7.5,
        )
    else:
        df = agama.DistributionFunction(
            type="DoublePowerLaw",
            norm=bulge_mass + 0.15 * halo_mass,
            slopeIn=1.4,
            slopeOut=4.2,
            J0=1500.0,
        )

    gm = agama.GalaxyModel(pot, df, af)
    agama.setRandomSeed(seed)
    posvel, _masses = gm.sample(n_particles)
    posvel_arr = np.asarray(posvel, dtype=float)
    actions = np.asarray(af(posvel_arr), dtype=float)

    radii = np.geomspace(r_min, r_max, n_radial)
    pts = np.column_stack([radii, np.zeros_like(radii), np.zeros_like(radii)])
    forces = np.asarray(pot.force(pts), dtype=float)
    v_circ = np.sqrt(np.maximum(0.0, -radii * forces[:, 0]))
    f_solar = np.asarray(pot.force(np.array([[8.2, 0.0, 0.0]], dtype=float)), dtype=float)
    v_circ_solar = float(np.sqrt(max(0.0, -8.2 * float(f_solar[0, 0]))))

    radial_profile = [
        {"r_kpc": round(float(r), 4), "v_circ_kms": fin(round(float(vc), 4))}
        for r, vc in zip(radii, v_circ)
    ]

    if _plot_data is not None:
        _plot_data["radii"] = [float(r) for r in radii]
        _plot_data["v_circ"] = [float(vc) for vc in v_circ]
        _plot_data["jr"] = [float(x) for x in actions[:, 0]] if actions.ndim == 2 and actions.shape[1] >= 1 else []
        _plot_data["jz"] = [float(x) for x in actions[:, 1]] if actions.ndim == 2 and actions.shape[1] >= 2 else []

    median_jr = fin(float(np.median(actions[:, 0]))) if actions.size and actions.ndim == 2 else None
    median_jz = fin(float(np.median(actions[:, 1]))) if actions.size and actions.ndim == 2 and actions.shape[1] > 1 else None
    log(f"agama {agama_version}: v_circ(8.2 kpc) = {v_circ_solar:.2f} km/s, sampled {len(posvel_arr)} stars")
    return {
        "toolkit": "agama",
        "agama_version": agama_version,
        "df_kind": df_kind,
        "potential_source": potential_source,
        "n_particles": int(len(posvel_arr)),
        "v_circ_solar_kms": fin(round(v_circ_solar, 4)),
        "median_jr_kpc_kms": fin(round(median_jr, 4)) if median_jr is not None else None,
        "median_jz_kpc_kms": fin(round(median_jz, 4)) if median_jz is not None else None,
        "radial_profile": radial_profile,
    }


def _figure(res, png_path, plot_data=None):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else {}
    fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.2, 4.0), dpi=120)
    radii = src.get("radii", [])
    v_circ = src.get("v_circ", [])
    if radii and v_circ:
        ax0.plot(radii, v_circ, color="#1d4ed8", lw=2.0)
    ax0.set_xlabel("Galactocentric radius R (kpc)")
    ax0.set_ylabel("Circular velocity v_c (km/s)")
    ax0.set_title(f"AGAMA Rotation Curve ({res['potential_source']})")

    jr = src.get("jr", [])
    jz = src.get("jz", [])
    if jr and jz:
        ax1.scatter(jr, jz, s=10, alpha=0.6, color="#0f766e")
    ax1.set_xlabel("Radial action J_r (kpc km/s)")
    ax1.set_ylabel("Vertical action J_z (kpc km/s)")
    ax1.set_title(f"Action Space ({res['df_kind']})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def run_agama(ctx, inputs, options):
    ctx.progress(None, f"running AGAMA ({options.get('df_kind', 'quasi_isothermal')})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("action-angle galactic dynamics", "agama", res["agama_version"], module="agama")
    ctx.progress(0.75, "writing results")
    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    rows = [
        ["agama version", res["agama_version"], ""],
        ["DF family", res["df_kind"], ""],
        ["Potential source", res["potential_source"], ""],
        ["Sampled stars", res["n_particles"], ""],
        ["v_circ(8.2 kpc)", res["v_circ_solar_kms"], "km/s"],
        ["Median J_r", res["median_jr_kpc_kms"], "kpc km/s"],
        ["Median J_z", res["median_jz_kpc_kms"], "kpc km/s"],
    ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "AGAMA dynamics summary")

    prof_cols = [
        {"id": "r_kpc", "label": "R", "unit": "kpc"},
        {"id": "v_circ_kms", "label": "v_circ", "unit": "km/s"},
    ]
    rel = ctx.write_json(
        "radial_profile.json",
        _table(prof_cols, [[r["r_kpc"], r["v_circ_kms"]] for r in res["radial_profile"]]),
    )
    ctx.artifact("table", rel, "AGAMA rotation curve")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.9, "plotting rotation curve & actions")
        try:
            _figure(res, ctx.out_dir / "agama.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/agama.png", "AGAMA rotation curve & action space")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "agama_version": res["agama_version"],
        "v_circ_solar_kms": res["v_circ_solar_kms"],
        "n_particles": res["n_particles"],
    }


def run_script(action, inputs, options):
    """Standalone script repeating this run with agama directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight AGAMA lab run directly.\n\n'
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
        "    print('agama ok:', res['v_circ_solar_kms'])\n"
    )
