"""galax lab adapter: JAX-accelerated galactic potentials, orbits, and rotation curves.

`compute` is the whole science path and imports only stdlib, numpy, jax, unxt, and galax.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Build composite Milky Way potential, evaluate rotation curve, and integrate 3D orbits via galax."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    workflow = str(opt.get("workflow", "orbit")).strip().lower()
    if workflow not in ("orbit", "potential_profile"):
        raise ValueError(f"Unsupported workflow {workflow!r}; expected 'orbit' or 'potential_profile'")

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    t_total_gyr = float(opt.get("t_total_gyr", 1.5))
    n_steps = int(opt.get("n_steps", 200))
    x0 = float(opt.get("x_kpc", 8.122))
    y0 = float(opt.get("y_kpc", 0.0))
    z0 = float(opt.get("z_kpc", 0.025))
    vx0 = float(opt.get("vx_kms", 11.1))
    vy0 = float(opt.get("vy_kms", 232.24))
    vz0 = float(opt.get("vz_kms", 7.25))

    bulge_mass = float(opt.get("bulge_mass_1e10", 0.5))
    bulge_a = float(opt.get("bulge_a_kpc", 0.6))
    disk_mass = float(opt.get("disk_mass_1e10", 6.8))
    disk_a = float(opt.get("disk_a_kpc", 3.0))
    disk_b = float(opt.get("disk_b_kpc", 0.28))
    halo_mvir = float(opt.get("halo_mvir_1e12", 0.8))
    halo_rs = float(opt.get("halo_rs_kpc", 16.0))
    halo_c = float(opt.get("halo_c_vir", 12.0))

    for pname, val in (
        ("t_total_gyr", t_total_gyr),
        ("x_kpc", x0),
        ("y_kpc", y0),
        ("z_kpc", z0),
        ("vx_kms", vx0),
        ("vy_kms", vy0),
        ("vz_kms", vz0),
        ("bulge_mass_1e10", bulge_mass),
        ("bulge_a_kpc", bulge_a),
        ("disk_mass_1e10", disk_mass),
        ("disk_a_kpc", disk_a),
        ("disk_b_kpc", disk_b),
        ("halo_mvir_1e12", halo_mvir),
        ("halo_rs_kpc", halo_rs),
        ("halo_c_vir", halo_c),
    ):
        if not math.isfinite(val):
            raise ValueError(f"galax parameter {pname!r} must be finite")

    if not (0.05 <= t_total_gyr <= 10.0):
        raise ValueError("t_total_gyr must be in [0.05, 10.0]")
    if not (16 <= n_steps <= 2000):
        raise ValueError("n_steps must be in [16, 2000]")
    if bulge_mass < 0.0 or disk_mass < 0.0 or halo_mvir < 0.0:
        raise ValueError("Potential component masses must be >= 0")
    if bulge_mass == 0.0 and disk_mass == 0.0 and halo_mvir == 0.0:
        raise ValueError("At least one potential component (bulge, disk, or halo) must have mass > 0")
    if not (0.02 <= bulge_a <= 20.0):
        raise ValueError("bulge_a_kpc must be in [0.02, 20.0]")
    if not (0.1 <= disk_a <= 30.0) or not (0.02 <= disk_b <= 10.0):
        raise ValueError("disk scale parameters out of bounds")
    if not (0.5 <= halo_rs <= 100.0) or not (1.5 <= halo_c <= 40.0):
        raise ValueError("halo scale radius or concentration out of bounds")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import galax
            import galax.coordinates as gc
            import galax.dynamics as gd
            import galax.potential as gp
            import jax
            import jax.numpy as jnp
            import unxt as u
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'galax' (or 'jax'/'unxt'). Install the 'jax' managed "
            "environment (or run: pip install galax jax unxt)."
        ) from exc

    try:
        galax_version = meta.version("galax")
    except Exception:
        galax_version = str(getattr(galax, "__version__", "installed"))
    try:
        jax_version = meta.version("jax")
    except Exception:
        jax_version = str(getattr(jax, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"initial_conditions": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    def _read_confined_bytes(raw_path, allowed_exts, max_bytes, label):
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
            msg = (
                f"{label} path {p.name!r} is outside allowed input roots"
                if roots
                else f"{label} path {raw_str!r} escapes working directory"
            )
            raise ValueError(msg)

        if open_target.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {open_target.suffix!r})"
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
        return open_target.name, raw_bytes

    def _parse_ic_table(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        ics = []

        def _norm(col):
            return re.sub(r"[^a-z0-9_]+", "", col.strip().lower())

        for line_no, raw_ln in enumerate(raw_text.splitlines(), start=1):
            s = raw_ln.strip()
            if not s or s.startswith("#"):
                continue
            if delim_opt == "auto":
                if "\t" in s:
                    parts = [p.strip() for p in s.split("\t")]
                elif "," in s:
                    parts = [p.strip() for p in s.split(",")]
                else:
                    parts = s.split()
            else:
                parts = [p.strip() for p in s.split(sep)] if sep is not None else s.split()
            parts = [p for p in parts if p != ""]
            if len(parts) < 6:
                continue
            if header is None:
                try:
                    float(parts[0])
                    raise ValueError(
                        "Initial conditions table must begin with a header row (x_kpc, y_kpc, z_kpc, vx_kms, vy_kms, vz_kms)"
                    )
                except ValueError as exc:
                    if "Initial conditions table must begin" in str(exc):
                        raise
                header = [_norm(c) for c in parts]
                continue
            if len(parts) != len(header):
                raise ValueError(f"Initial conditions row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            xk = next((k for k in ("x_kpc", "x") if k in rmap), None)
            yk = next((k for k in ("y_kpc", "y") if k in rmap), None)
            zk = next((k for k in ("z_kpc", "z") if k in rmap), None)
            vxk = next((k for k in ("vx_kms", "vx", "v_x") if k in rmap), None)
            vyk = next((k for k in ("vy_kms", "vy", "v_y") if k in rmap), None)
            vzk = next((k for k in ("vz_kms", "vz", "v_z") if k in rmap), None)
            if None in (xk, yk, zk, vxk, vyk, vzk):
                raise ValueError(f"Initial conditions header {header} must contain x, y, z, vx, vy, vz columns")
            lk = next((k for k in ("label", "name", "id") if k in rmap), None)
            vals = [float(rmap[k]) for k in (xk, yk, zk, vxk, vyk, vzk)]
            if not all(math.isfinite(v) for v in vals):
                raise ValueError(f"Initial conditions row {line_no} contains non-finite coordinate or velocity")
            ics.append({
                "label": rmap[lk] if lk else f"orbit_{len(ics) + 1}",
                "x_kpc": vals[0],
                "y_kpc": vals[1],
                "z_kpc": vals[2],
                "vx_kms": vals[3],
                "vy_kms": vals[4],
                "vz_kms": vals[5],
            })
            if len(ics) >= 32:
                break
        if not ics:
            raise ValueError("Initial conditions table contains zero valid rows")
        return ics

    def _unxt_strip(quantity, unit_str):
        if hasattr(quantity, "ustrip"):
            return np.asarray(quantity.ustrip(unit_str), dtype=float)
        if hasattr(quantity, "to_value"):
            return np.asarray(quantity.to_value(unit_str), dtype=float)
        return np.asarray(u.ustrip(unit_str, quantity), dtype=float)

    jax.config.update("jax_enable_x64", True)

    comp_map = {}
    if bulge_mass > 0.0:
        comp_map["bulge"] = gp.HernquistPotential(
            m_tot=u.Quantity(bulge_mass * 1.0e10, "Msun"),
            r_s=u.Quantity(bulge_a, "kpc"),
            units="galactic",
        )
    if disk_mass > 0.0:
        comp_map["disk"] = gp.MiyamotoNagaiPotential(
            m_tot=u.Quantity(disk_mass * 1.0e10, "Msun"),
            a=u.Quantity(disk_a, "kpc"),
            b=u.Quantity(disk_b, "kpc"),
            units="galactic",
        )
    if halo_mvir > 0.0:
        f_c = math.log(1.0 + halo_c) - halo_c / (1.0 + halo_c)
        comp_map["halo"] = gp.NFWPotential(
            m=u.Quantity((halo_mvir * 1.0e12) / f_c, "Msun"),
            r_s=u.Quantity(halo_rs, "kpc"),
            units="galactic",
        )

    if len(comp_map) == 1:
        pot = next(iter(comp_map.values()))
    else:
        try:
            pot = gp.CompositePotential(**comp_map)
        except TypeError:
            import equinox as eqx
            from xmmutablemap import ImmutableMap

            class _CompatCompositePotential(gp.AbstractCompositePotential):
                _data: dict
                units: object = eqx.field(static=True)
                constants: ImmutableMap = eqx.field(default_factory=lambda: gp.default_constants)

            first = next(iter(comp_map.values()))
            pot = _CompatCompositePotential(_data=dict(comp_map), units=first.units, constants=first.constants)

    ic_raw = inputs_map.get("initial_conditions")
    if ic_raw is not None and str(ic_raw).strip():
        ic_name, ic_bytes = _read_confined_bytes(
            ic_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Initial conditions table"
        )
        try:
            ic_text = ic_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Initial conditions table must be UTF-8 text: {exc}") from exc
        ics = _parse_ic_table(ic_text)
        ic_source = f"uploaded:{ic_name}"
    else:
        ics = [{
            "label": "solar_circle",
            "x_kpc": x0,
            "y_kpc": y0,
            "z_kpc": z0,
            "vx_kms": vx0,
            "vy_kms": vy0,
            "vz_kms": vz0,
        }]
        ic_source = "default_options"

    log(f"Running galax {galax_version} (JAX {jax_version}, workflow={workflow}, components={list(comp_map)})")

    # Midplane rotation curve and density profile
    n_radial = 48
    r_grid = np.geomspace(0.3, 60.0, n_radial)
    q_grid = u.Quantity(
        jnp.stack([jnp.asarray(r_grid), jnp.zeros(n_radial), jnp.zeros(n_radial)], axis=-1),
        "kpc",
    )
    t0_q = u.Quantity(0.0, "Gyr")
    phi_prof = _unxt_strip(pot.potential(q_grid, t0_q), "km2 / s2")
    acc_prof = _unxt_strip(pot.acceleration(q_grid, t0_q), "km2 / (s2 * kpc)")
    vc_prof = np.sqrt(np.maximum(0.0, -r_grid * acc_prof[:, 0]))
    rho_prof = np.maximum(0.0, _unxt_strip(pot.density(q_grid, t0_q), "Msun / kpc3"))

    rotation_curve = []
    for i in range(n_radial):
        rotation_curve.append({
            "r_kpc": round(float(r_grid[i]), 4),
            "v_circ_kms": round(float(vc_prof[i]), 3),
            "phi_kms2": round(float(phi_prof[i]), 2),
            "rho_msun_kpc3": float(f"{float(rho_prof[i]):.4e}"),
        })

    v_circ_8kpc = round(float(np.interp(8.122, r_grid, vc_prof)), 3)

    orbits_summary = []
    primary_trajectory = []
    if workflow == "orbit":
        ts = u.Quantity(jnp.linspace(0.0, t_total_gyr, n_steps + 1), "Gyr")
        t_gyr = _unxt_strip(ts, "Gyr")
        for idx, ic in enumerate(ics):
            w0 = gc.PhaseSpaceCoordinate(
                q=u.Quantity([ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]], "kpc"),
                p=u.Quantity([ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]], "km/s"),
                t=u.Quantity(0.0, "Gyr"),
            )
            orbit = gd.evaluate_orbit(pot, w0, ts)
            ox = _unxt_strip(orbit.q.x, "kpc")
            oy = _unxt_strip(orbit.q.y, "kpc")
            oz = _unxt_strip(orbit.q.z, "kpc")
            ovx = _unxt_strip(orbit.p.x, "km/s")
            ovy = _unxt_strip(orbit.p.y, "km/s")
            ovz = _unxt_strip(orbit.p.z, "km/s")
            ophi = _unxt_strip(pot.potential(orbit.q, ts), "km2 / s2")
            r_orb = np.sqrt(ox * ox + oy * oy + oz * oz)
            r_peri = float(np.min(r_orb))
            r_apo = float(np.max(r_orb))
            ecc = (r_apo - r_peri) / max(r_apo + r_peri, 1.0e-12)
            z_max = float(np.max(np.abs(oz)))
            l_z = float(np.mean(ox * ovy - oy * ovx))
            e_tot = 0.5 * (ovx * ovx + ovy * ovy + ovz * ovz) + ophi
            e0 = float(e_tot[0])
            rel_drift = float(np.max(np.abs(e_tot - e0)) / max(abs(e0), 1.0e-6))

            orbits_summary.append({
                "label": ic["label"],
                "r_peri_kpc": round(r_peri, 4),
                "r_apo_kpc": round(r_apo, 4),
                "eccentricity": round(ecc, 5),
                "z_max_kpc": round(z_max, 4),
                "l_z_kpc_kms": round(l_z, 2),
                "energy_initial_kms2": round(e0, 2),
                "rel_energy_drift": float(f"{rel_drift:.4e}"),
            })
            if idx == 0:
                keep = np.unique(np.linspace(0, len(t_gyr) - 1, min(160, len(t_gyr))).astype(int))
                for k in keep:
                    primary_trajectory.append({
                        "t_gyr": round(float(t_gyr[k]), 5),
                        "x_kpc": round(float(ox[k]), 5),
                        "y_kpc": round(float(oy[k]), 5),
                        "z_kpc": round(float(oz[k]), 5),
                    })

    if _plot_data is not None:
        _plot_data["rotation_curve"] = rotation_curve
        _plot_data["primary_trajectory"] = primary_trajectory

    return {
        "toolkit": "galax",
        "galax_version": galax_version,
        "jax_version": jax_version,
        "workflow": workflow,
        "components": list(comp_map.keys()),
        "ic_source": ic_source,
        "n_orbits": len(orbits_summary),
        "t_total_gyr": round(t_total_gyr, 4),
        "n_steps": n_steps,
        "v_circ_at_solar_kpc_kms": v_circ_8kpc,
        "orbits": orbits_summary,
        "rotation_curve": rotation_curve,
        "primary_trajectory": primary_trajectory,
    }


def _figure(res, png_path, plot_data=None):
    import numpy as np

    rc = res.get("rotation_curve") or []
    traj = res.get("primary_trajectory") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.4, 3.8), dpi=150)
        if traj:
            ax0.plot([p["x_kpc"] for p in traj], [p["y_kpc"] for p in traj], "-", color="#1f4e78", lw=1.4)
            ax0.plot([traj[0]["x_kpc"]], [traj[0]["y_kpc"]], "o", color="#d95f02", ms=5, label="Start")
            ax0.set_aspect("equal", adjustable="datalim")
            ax0.set_xlabel("x (kpc)")
            ax0.set_ylabel("y (kpc)")
            ax0.set_title("galax 3D orbit projection (x-y)")
            ax0.legend(frameon=False, fontsize=8)
        else:
            ax0.text(0.5, 0.5, "Potential profile mode", ha="center", va="center", transform=ax0.transAxes)
            ax0.set_title("galax potential profile")

        if rc:
            ax1.plot([r["r_kpc"] for r in rc], [r["v_circ_kms"] for r in rc], "-", color="#1b9e77", lw=1.8)
            ax1.set_xscale("log")
        ax1.set_xlabel("Galactocentric radius r (kpc)")
        ax1.set_ylabel(r"$v_{\rm circ}$ (km/s)")
        ax1.set_title(f"Rotation curve (v_c(8.1 kpc)={res['v_circ_at_solar_kpc_kms']:.1f} km/s)")
        fig.tight_layout()
        fig.savefig(png_path)
        plt.close(fig)
        return
    except ImportError:
        pass

    import struct
    import zlib
    from pathlib import Path

    w_px, h_px = 640, 360
    img = np.full((h_px, w_px, 3), 255, dtype=np.uint8)
    pad_l, pad_r, pad_t, pad_b = 56, 28, 28, 42
    img[pad_t, pad_l : w_px - pad_r] = (80, 90, 105)
    img[h_px - pad_b, pad_l : w_px - pad_r] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, pad_l] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, w_px - pad_r] = (80, 90, 105)
    if rc:
        xs = np.array([r["r_kpc"] for r in rc], dtype=float)
        ys = np.array([r["v_circ_kms"] for r in rc], dtype=float)
        x0, x1 = float(xs.min()), max(float(xs.max()), float(xs.min()) + 1e-6)
        y0, y1 = float(ys.min()), max(float(ys.max()), float(ys.min()) + 1e-6)
        pw = w_px - pad_l - pad_r
        ph = h_px - pad_t - pad_b
        pts = [
            (
                int(round(pad_l + (xv - x0) / (x1 - x0) * pw)),
                int(round(h_px - pad_b - (yv - y0) / (y1 - y0) * ph)),
            )
            for xv, yv in zip(xs, ys)
        ]
        for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
            n_s = max(abs(bx - ax), abs(by - ay), 1)
            for px, py in zip(np.linspace(ax, bx, n_s + 1).astype(int), np.linspace(ay, by, n_s + 1).astype(int)):
                img[max(0, py - 1) : min(h_px, py + 2), max(0, px - 1) : min(w_px, px + 2)] = (31, 78, 120)

    raw = b"".join(b"\x00" + img[row].tobytes() for row in range(h_px))

    def _chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w_px, h_px, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")
    Path(png_path).write_bytes(png_bytes)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def integrate(ctx, inputs, options):
    ctx.progress(None, f"running galax + jax ({options['workflow']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("differentiable galactic dynamics", "galax", res["galax_version"], module="galax", jax=res["jax_version"])
    ctx.progress(0.75, "writing results")

    orb_cols = [
        {"id": "label", "label": "Orbit"},
        {"id": "r_peri_kpc", "label": "r_peri", "unit": "kpc"},
        {"id": "r_apo_kpc", "label": "r_apo", "unit": "kpc"},
        {"id": "eccentricity", "label": "Eccentricity"},
        {"id": "z_max_kpc", "label": "|z|_max", "unit": "kpc"},
        {"id": "l_z_kpc_kms", "label": "L_z", "unit": "kpc km/s"},
        {"id": "rel_energy_drift", "label": "max |dE/E0|"},
    ]
    rel = ctx.write_json(
        "orbits.json",
        _table(orb_cols, [[r[c["id"]] for c in orb_cols] for r in res["orbits"]]),
    )
    ctx.artifact("table", rel, "galax orbit summary")

    rc_cols = [
        {"id": "r_kpc", "label": "Radius", "unit": "kpc"},
        {"id": "v_circ_kms", "label": "v_circ", "unit": "km/s"},
        {"id": "phi_kms2", "label": "Potential", "unit": "km^2/s^2"},
        {"id": "rho_msun_kpc3", "label": "Density", "unit": "Msun/kpc^3"},
    ]
    rel = ctx.write_json(
        "rotation_curve.json",
        _table(rc_cols, [[r[c["id"]] for c in rc_cols] for r in res["rotation_curve"]]),
    )
    ctx.artifact("table", rel, "galax midplane rotation curve")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.88, "plotting orbit & rotation curve")
        try:
            _figure(res, ctx.out_dir / "galax.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/galax.png", "galax orbit & rotation curve")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "galax_version": res["galax_version"],
        "jax_version": res["jax_version"],
        "workflow": res["workflow"],
        "n_orbits": res["n_orbits"],
        "v_circ_at_solar_kpc_kms": res["v_circ_at_solar_kpc_kms"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with galax and jax directly."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight galax (JAX) lab run directly.\n\n'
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
        "    print('n_orbits =', res['n_orbits'], 'v_circ(R0) =', res['v_circ_at_solar_kpc_kms'])\n"
    )
