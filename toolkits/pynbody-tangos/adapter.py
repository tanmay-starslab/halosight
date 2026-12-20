"""pynbody / tangos lab adapter: snapshot centering, alignment, radial profiles, and tangos SQLite queries.

`compute` is the whole science path and imports only stdlib, numpy, pynbody, and optional tangos.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run pynbody snapshot centering, angular-momentum alignment, radial profiling, and tangos query."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import tempfile
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import pynbody
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'pynbody'. Install the 'cgm' managed environment "
            "(or run: pip install pynbody tangos)."
        ) from exc

    try:
        pb_version = meta.version("pynbody")
    except Exception:
        pb_version = str(getattr(pynbody, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"snapshot": str(inputs)}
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

    def _confine_and_stat(raw_path, allowed_exts, max_bytes, label, read_bytes=False):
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
        raw_data = None
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
            if read_bytes:
                with os.fdopen(fd, "rb") as fh:
                    fd = -1
                    raw_data = fh.read(max_bytes + 1)
                if not raw_data:
                    raise ValueError(f"{label} {p.name!r} is empty")
                if len(raw_data) > max_bytes:
                    raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        finally:
            if fd >= 0:
                os.close(fd)

        return open_target, raw_data

    preset_cfgs = {
        "nihao_mw": {
            "log10_m200": 12.08,
            "log10_mstar": 10.65,
            "concentration": 10.5,
            "r200_kpc": 210.0,
            "r_max_kpc": 80.0,
            "bulge_fraction": 0.22,
            "disk_scale_kpc": 3.4,
            "gas_fraction": 0.14,
            "sigma_gas_kms": 18.0,
        },
        "eagle_group": {
            "log10_m200": 13.30,
            "log10_mstar": 11.20,
            "concentration": 6.8,
            "r200_kpc": 520.0,
            "r_max_kpc": 180.0,
            "bulge_fraction": 0.58,
            "disk_scale_kpc": 6.2,
            "gas_fraction": 0.06,
            "sigma_gas_kms": 38.0,
        },
        "fire_dwarf": {
            "log10_m200": 10.45,
            "log10_mstar": 8.40,
            "concentration": 14.0,
            "r200_kpc": 62.0,
            "r_max_kpc": 25.0,
            "bulge_fraction": 0.12,
            "disk_scale_kpc": 1.2,
            "gas_fraction": 0.42,
            "sigma_gas_kms": 11.0,
        },
        "illustris_massive": {
            "log10_m200": 14.20,
            "log10_mstar": 11.65,
            "concentration": 5.2,
            "r200_kpc": 980.0,
            "r_max_kpc": 280.0,
            "bulge_fraction": 0.78,
            "disk_scale_kpc": 8.5,
            "gas_fraction": 0.03,
            "sigma_gas_kms": 62.0,
        },
    }

    preset_id = str(opt.get("preset", "nihao_mw")).strip().lower()
    if preset_id not in preset_cfgs:
        raise ValueError(f"Unsupported preset {preset_id!r}")
    align_mode = str(opt.get("alignment", "face_on")).strip().lower()
    if align_mode not in ("face_on", "edge_on", "principal_axes"):
        raise ValueError(f"Unsupported alignment {align_mode!r}; expected face_on, edge_on, or principal_axes")
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    halo_id = int(opt.get("halo_id", 1))
    log10_m200 = float(opt.get("log10_m200", preset_cfgs[preset_id]["log10_m200"]))
    log10_mstar = float(opt.get("log10_mstar", preset_cfgs[preset_id]["log10_mstar"]))
    concentration = float(opt.get("concentration", preset_cfgs[preset_id]["concentration"]))
    r200_kpc = float(opt.get("r200_kpc", preset_cfgs[preset_id]["r200_kpc"]))
    r_max_kpc = float(opt.get("r_max_kpc", preset_cfgs[preset_id]["r_max_kpc"]))
    align_radius_kpc = float(opt.get("align_radius_kpc", 15.0))
    n_bins = int(opt.get("n_bins", 24))
    n_particles = int(opt.get("n_particles", 2400))
    n_tree_steps = int(opt.get("n_tree_steps", 8))
    redshift = float(opt.get("redshift", 0.0))
    run_tangos = bool(opt.get("run_tangos", True))
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("log10_m200", log10_m200),
        ("log10_mstar", log10_mstar),
        ("concentration", concentration),
        ("r200_kpc", r200_kpc),
        ("r_max_kpc", r_max_kpc),
        ("align_radius_kpc", align_radius_kpc),
        ("redshift", redshift),
    ):
        if not math.isfinite(val):
            raise ValueError(f"pynbody parameter {pname!r} must be finite")

    if not (0 <= halo_id <= 10_000_000):
        raise ValueError("halo_id must be in [0, 10000000]")
    if not (8.5 <= log10_m200 <= 15.5):
        raise ValueError("log10_m200 must be in [8.5, 15.5]")
    if not (7.0 <= log10_mstar <= 12.5):
        raise ValueError("log10_mstar must be in [7.0, 12.5]")
    if not (2.0 <= concentration <= 25.0):
        raise ValueError("concentration must be in [2.0, 25.0]")
    if not (10.0 <= r200_kpc <= 1000.0):
        raise ValueError("r200_kpc must be in [10.0, 1000.0]")
    if not (2.0 <= r_max_kpc <= 400.0):
        raise ValueError("r_max_kpc must be in [2.0, 400.0]")
    if not (0.5 <= align_radius_kpc <= 50.0):
        raise ValueError("align_radius_kpc must be in [0.5, 50.0]")
    if not (6 <= n_bins <= 80):
        raise ValueError("n_bins must be in [6, 80]")
    if not (128 <= n_particles <= 20000):
        raise ValueError("n_particles must be in [128, 20000]")
    if not (3 <= n_tree_steps <= 32):
        raise ValueError("n_tree_steps must be in [3, 32]")
    if not (0.0 <= redshift <= 6.0):
        raise ValueError("redshift must be in [0.0, 6.0]")

    def _parse_particle_table(raw_text):
        lines = raw_text.splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        coords = []
        masses = []
        vels = []
        has_vel_cols = False
        idx_map = {}

        def _norm_col(name):
            return re.sub(r"[^a-z0-9_]+", "", name.strip().lower())

        for line_no, raw_ln in enumerate(lines, start=1):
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
            if not parts:
                continue

            if header is None:
                try:
                    float(parts[0])
                    raise ValueError(
                        "Particle table must begin with a header row naming x, y, z (e.g. x_kpc,y_kpc,z_kpc,mass_msun)"
                    )
                except ValueError as exc:
                    if "Particle table must begin" in str(exc):
                        raise
                header = [_norm_col(c) for c in parts]
                for alias_group, target in (
                    (("x", "x_kpc", "xpos"), "x"),
                    (("y", "y_kpc", "ypos"), "y"),
                    (("z", "z_kpc", "zpos"), "z"),
                    (("m", "mass", "mass_msun", "msol"), "mass"),
                    (("vx", "vx_kms"), "vx"),
                    (("vy", "vy_kms"), "vy"),
                    (("vz", "vz_kms"), "vz"),
                ):
                    for a in alias_group:
                        if a in header and target not in idx_map:
                            idx_map[target] = header.index(a)
                if not all(k in idx_map for k in ("x", "y", "z")):
                    raise ValueError(
                        f"Particle table header {header} lacks required coordinate columns (x, y, z)"
                    )
                has_vel_cols = all(k in idx_map for k in ("vx", "vy", "vz"))
                continue

            if len(parts) < 3:
                raise ValueError(f"Particle table row {line_no} has fewer than 3 columns")
            try:
                xv = float(parts[idx_map["x"]])
                yv = float(parts[idx_map["y"]])
                zv = float(parts[idx_map["z"]])
            except (ValueError, IndexError) as exc:
                raise ValueError(f"Particle table row {line_no} has invalid coordinate: {exc}") from exc
            if not (math.isfinite(xv) and math.isfinite(yv) and math.isfinite(zv)):
                raise ValueError(f"Particle table row {line_no} contains non-finite coordinates")
            mv = 1e8
            if "mass" in idx_map and idx_map["mass"] < len(parts):
                mv = float(parts[idx_map["mass"]])
                if not math.isfinite(mv) or mv <= 0.0:
                    raise ValueError(f"Particle table row {line_no} mass must be finite and positive")
            coords.append([xv, yv, zv])
            masses.append(mv)
            if has_vel_cols:
                vxv = float(parts[idx_map["vx"]])
                vyv = float(parts[idx_map["vy"]])
                vzv = float(parts[idx_map["vz"]])
                if not (math.isfinite(vxv) and math.isfinite(vyv) and math.isfinite(vzv)):
                    raise ValueError(f"Particle table row {line_no} contains non-finite velocities")
                vels.append([vxv, vyv, vzv])

        if len(coords) < 16:
            raise ValueError(
                f"Particle table contains only {len(coords)} valid rows (need at least 16 particle rows)"
            )
        return coords, masses, (vels if has_vel_cols else None)

    def _compute_inertia(target_snap, rad_kpc):
        sub = target_snap
        try:
            filt_sub = target_snap[pynbody.filt.Sphere(f"{rad_kpc} kpc")]
            if len(filt_sub) >= 16:
                sub = filt_sub
        except Exception:
            pass
        pos_arr = np.asarray(sub["pos"].in_units("kpc"), dtype=float)
        mass_arr = np.asarray(sub["mass"].in_units("Msol"), dtype=float)
        r2 = np.sum(pos_arr ** 2, axis=1)
        w = mass_arr / np.maximum(r2, 1e-6)
        w_sum = max(float(np.sum(w)), 1e-30)
        tensor = (pos_arr.T * w) @ pos_arr / w_sum
        eigvals, eigvecs = np.linalg.eigh(tensor)
        order = np.argsort(eigvals)[::-1]
        eigvals = np.maximum(eigvals[order], 1e-12)
        rot = eigvecs[:, order].T
        if float(np.linalg.det(rot)) < 0.0:
            rot[2, :] *= -1.0
        a_axis = math.sqrt(float(eigvals[0]))
        ba_val = max(0.05, min(1.0, math.sqrt(float(eigvals[1])) / max(a_axis, 1e-12)))
        ca_val = max(0.05, min(ba_val, math.sqrt(float(eigvals[2])) / max(a_axis, 1e-12)))
        triax_val = (1.0 - ba_val * ba_val) / max(1.0 - ca_val * ca_val, 1e-6)
        return round(ba_val, 4), round(ca_val, 4), round(max(0.0, min(1.0, triax_val)), 4), rot

    snap_raw = inputs_map.get("snapshot")
    tangos_raw = inputs_map.get("tangos_db")
    warnings = []
    source_kind = f"preset:{preset_id}"
    halo_selected = None
    has_velocities = False
    snap = None
    target = None

    if snap_raw is not None and str(snap_raw).strip():
        snap_ext_set = {".hdf5", ".h5", ".std", ".tipsy", ".csv", ".tsv", ".dat", ".txt"}
        is_ascii = Path(str(snap_raw).strip()).suffix.lower() in {".csv", ".tsv", ".dat", ".txt"}
        snap_path, snap_bytes = _confine_and_stat(
            snap_raw, snap_ext_set, 256_000_000, "Snapshot input", read_bytes=is_ascii
        )
        if not is_ascii:
            if snap_path.suffix.lower() in (".h5", ".hdf5"):
                with snap_path.open("rb") as fh:
                    if fh.read(8) != b"\x89HDF\r\n\x1a\n":
                        raise ValueError(f"{snap_path.name} is not a valid HDF5 file")
            snap = pynbody.load(str(snap_path))
            snap.physical_units()
            source_kind = f"uploaded_snapshot:{snap_path.name}"
            try:
                has_velocities = "vel" in snap.loadable_keys() or "vel" in snap.keys()
            except Exception:
                has_velocities = False
            try:
                halos = snap.halos()
                if halo_id in halos:
                    target = halos[halo_id]
                    halo_selected = halo_id
            except Exception:
                target = None
            if target is None:
                target = snap
        else:
            coords, masses, vels = _parse_particle_table(snap_bytes.decode("utf-8"))
            snap = pynbody.new(dm=len(coords))
            snap["pos"] = np.asarray(coords, dtype=float)
            snap["pos"].units = "kpc"
            snap["mass"] = np.asarray(masses, dtype=float)
            snap["mass"].units = "Msol"
            if vels is not None:
                vel_arr = np.asarray(vels, dtype=float)
                snap["vel"] = vel_arr
                snap["vel"].units = "km s**-1"
                has_velocities = float(np.linalg.norm(vel_arr)) > 0.0
            target = snap
            source_kind = f"uploaded_table:{snap_path.name}"
    else:
        cfg = preset_cfgs[preset_id]
        n_dm = max(64, int(round(0.60 * n_particles)))
        n_star = max(32, int(round(0.25 * n_particles)))
        n_gas = max(32, n_particles - n_dm - n_star)
        m200_msun = 10.0 ** log10_m200
        mstar_msun = 10.0 ** log10_mstar
        gas_frac = cfg["gas_fraction"]
        mgas_msun = mstar_msun * (gas_frac / max(1.0 - gas_frac, 0.05))
        rng = np.random.default_rng(seed + (halo_id % 997))

        # Sample NFW dark-matter halo radii by inverse CDF bisection
        f_c = math.log(1.0 + concentration) - concentration / (1.0 + concentration)
        u_vals = rng.uniform(1e-4, 0.999, size=n_dm)
        r_s = r200_kpc / concentration
        lo = np.full(n_dm, 1e-4)
        hi = np.full(n_dm, concentration * 1.1)
        for _ in range(28):
            mid = 0.5 * (lo + hi)
            f_mid = (np.log(1.0 + mid) - mid / (1.0 + mid)) / f_c
            lo = np.where(f_mid < u_vals, mid, lo)
            hi = np.where(f_mid < u_vals, hi, mid)
        radii_dm = 0.5 * (lo + hi) * r_s
        cos_t = rng.uniform(-1.0, 1.0, size=n_dm)
        sin_t = np.sqrt(np.maximum(0.0, 1.0 - cos_t ** 2))
        phi_dm = rng.uniform(0.0, 2.0 * math.pi, size=n_dm)
        pos_dm = np.column_stack([radii_dm * sin_t * np.cos(phi_dm), radii_dm * sin_t * np.sin(phi_dm), radii_dm * cos_t])
        v_circ_scale = math.sqrt(4.3009e-6 * m200_msun / max(r200_kpc, 1.0))
        vel_dm = rng.normal(0.0, v_circ_scale * 0.65, size=(n_dm, 3))

        disk_scale = cfg["disk_scale_kpc"]
        bulge_frac = cfg["bulge_fraction"]
        sigma_gas = cfg["sigma_gas_kms"]

        r_star = rng.gamma(2.0, disk_scale, size=n_star)
        phi_star = rng.uniform(0.0, 2.0 * math.pi, size=n_star)
        z_star = rng.normal(0.0, disk_scale * (0.12 + 0.55 * bulge_frac), size=n_star)
        pos_star = np.column_stack([r_star * np.cos(phi_star), r_star * np.sin(phi_star), z_star])
        v_rot_star = v_circ_scale * (1.0 - 0.55 * bulge_frac) * np.sqrt(r_star / np.maximum(r_star + disk_scale, 0.2))
        vel_star = np.column_stack([
            -v_rot_star * np.sin(phi_star) + rng.normal(0.0, sigma_gas * 1.4, size=n_star),
            v_rot_star * np.cos(phi_star) + rng.normal(0.0, sigma_gas * 1.4, size=n_star),
            rng.normal(0.0, sigma_gas * (0.6 + bulge_frac), size=n_star),
        ])

        r_gas = rng.gamma(2.0, disk_scale * 1.5, size=n_gas)
        phi_gas = rng.uniform(0.0, 2.0 * math.pi, size=n_gas)
        z_gas = rng.normal(0.0, disk_scale * 0.08, size=n_gas)
        pos_gas = np.column_stack([r_gas * np.cos(phi_gas), r_gas * np.sin(phi_gas), z_gas])
        v_rot_gas = v_circ_scale * np.sqrt(r_gas / np.maximum(r_gas + disk_scale, 0.2))
        vel_gas = np.column_stack([
            -v_rot_gas * np.sin(phi_gas) + rng.normal(0.0, sigma_gas, size=n_gas),
            v_rot_gas * np.cos(phi_gas) + rng.normal(0.0, sigma_gas, size=n_gas),
            rng.normal(0.0, sigma_gas * 0.5, size=n_gas),
        ])

        tilt = 0.45 + 0.15 * (halo_id % 5)
        rot_init = np.array([
            [1.0, 0.0, 0.0],
            [0.0, math.cos(tilt), -math.sin(tilt)],
            [0.0, math.sin(tilt), math.cos(tilt)],
        ])
        snap = pynbody.new(dm=n_dm, star=n_star, gas=n_gas)
        snap.dm["pos"] = pos_dm @ rot_init.T + np.array([3.5, -2.0, 1.5])
        snap.dm["vel"] = vel_dm @ rot_init.T
        snap.dm["mass"] = np.full(n_dm, m200_msun / n_dm, dtype=float)
        snap.star["pos"] = pos_star @ rot_init.T + np.array([3.5, -2.0, 1.5])
        snap.star["vel"] = vel_star @ rot_init.T
        snap.star["mass"] = np.full(n_star, mstar_msun / n_star, dtype=float)
        snap.gas["pos"] = pos_gas @ rot_init.T + np.array([3.5, -2.0, 1.5])
        snap.gas["vel"] = vel_gas @ rot_init.T
        snap.gas["mass"] = np.full(n_gas, mgas_msun / n_gas, dtype=float)
        snap["pos"].units = "kpc"
        snap["vel"].units = "km s**-1"
        snap["mass"].units = "Msol"
        target = snap
        has_velocities = True

    log(f"Running pynbody {pb_version} ({source_kind}, alignment={align_mode})")
    pos_before = np.asarray(target["pos"].in_units("kpc"), dtype=float)
    mass_before = np.asarray(target["mass"].in_units("Msol"), dtype=float)
    com_before = np.average(pos_before, axis=0, weights=np.maximum(mass_before, 1e-30))
    centering_method = "pynbody.analysis.halo.center(ssc)"
    try:
        pynbody.analysis.halo.center(target, mode="ssc")
    except Exception as exc:
        warnings.append(f"pynbody.analysis.halo.center(ssc) fell back to mass-weighted COM: {exc}")
        centering_method = "mass_weighted_com"
        target["pos"] = pos_before - com_before
        target["pos"].units = "kpc"
    pos_after = np.asarray(target["pos"].in_units("kpc"), dtype=float)
    com_after = np.average(pos_after, axis=0, weights=np.maximum(mass_before, 1e-30))
    center_shift_kpc = float(np.linalg.norm(com_before - com_after))

    if align_mode == "principal_axes":
        ba, ca, triax, rot = _compute_inertia(target, align_radius_kpc)
        target.rotate(rot)
        alignment_method = "principal_axes_rotate"
    elif align_mode == "edge_on":
        if has_velocities:
            try:
                pynbody.analysis.angmom.sideon(target, disk_size=f"{align_radius_kpc} kpc")
                alignment_method = "pynbody.analysis.angmom.sideon"
            except Exception as exc:
                warnings.append(f"angmom.sideon fell back to principal-axes: {exc}")
                _, _, _, rot = _compute_inertia(target, align_radius_kpc)
                target.rotate(rot)
                alignment_method = "principal_axes_fallback"
        else:
            _, _, _, rot = _compute_inertia(target, align_radius_kpc)
            target.rotate(rot)
            alignment_method = "principal_axes_no_vel"
        ba, ca, triax, _ = _compute_inertia(target, align_radius_kpc)
    else:
        if has_velocities:
            try:
                pynbody.analysis.angmom.faceon(target, disk_size=f"{align_radius_kpc} kpc")
                alignment_method = "pynbody.analysis.angmom.faceon"
            except Exception as exc:
                warnings.append(f"angmom.faceon fell back to principal-axes: {exc}")
                _, _, _, rot = _compute_inertia(target, align_radius_kpc)
                target.rotate(rot)
                alignment_method = "principal_axes_fallback"
        else:
            _, _, _, rot = _compute_inertia(target, align_radius_kpc)
            target.rotate(rot)
            alignment_method = "principal_axes_no_vel"
        ba, ca, triax, _ = _compute_inertia(target, align_radius_kpc)

    if source_kind.startswith("preset:"):
        prof = pynbody.analysis.profile.Profile(
            target,
            ndim=3,
            type="log",
            rmin=f"{min(0.3, r_max_kpc * 0.05):.3f} kpc",
            rmax=f"{r_max_kpc:.3f} kpc",
            nbins=n_bins,
        )
    else:
        prof = pynbody.analysis.profile.Profile(target, ndim=3, type="log", nbins=n_bins)

    r_bins = [fin(x) for x in prof["rbins"].in_units("kpc")]
    dens_raw = [fin(x) for x in prof["density"].in_units("Msol kpc**-3")]
    mass_raw = [fin(x) for x in prof["mass_enc"].in_units("Msol")]
    try:
        v_raw = [fin(x) for x in prof["v_circ"].in_units("km s**-1")]
    except Exception as exc:
        warnings.append(f"pynbody profile v_circ fell back to Keplerian sqrt(GM/r): {exc}")
        v_raw = [
            fin(math.sqrt(max(0.0, 4.3009e-6 * m / max(r, 1e-4)))) if (r is not None and m is not None) else None
            for r, m in zip(r_bins, mass_raw)
        ]

    profile_rows = []
    for rk, dk, mk, vk in zip(r_bins, dens_raw, mass_raw, v_raw):
        if rk is None or mk is None:
            continue
        profile_rows.append({
            "r_kpc": round(rk, 4),
            "density_msun_kpc3": round(dk, 4) if dk is not None else None,
            "mass_enc_msun": round(mk, 4),
            "v_circ_kms": round(vk, 3) if vk is not None else None,
        })

    spin_param = None
    if has_velocities:
        try:
            spin_param = fin(pynbody.analysis.angmom.spin_parameter(target))
        except Exception:
            spin_param = None

    v_circ_valid = [row["v_circ_kms"] for row in profile_rows if row["v_circ_kms"] is not None]
    v_max_kms = max(v_circ_valid) if v_circ_valid else None
    r_vmax_kpc = None
    if v_max_kms is not None:
        for row in profile_rows:
            if row["v_circ_kms"] == v_max_kms:
                r_vmax_kpc = row["r_kpc"]
                break

    # Optional tangos SQLite merger-tree progenitor query
    has_tangos_db = tangos_raw is not None and str(tangos_raw).strip() != ""
    tangos_installed = False
    tangos_version = None
    tangos_executed = False
    tangos_track = []
    tangos_source = None

    if run_tangos or has_tangos_db:
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import tangos
                import tangos.core as tcore
                import tangos.core.halo as tcore_halo
            tangos_installed = True
            try:
                tangos_version = meta.version("tangos")
            except Exception:
                tangos_version = str(getattr(tangos, "__version__", "installed"))
        except ImportError as exc:
            if has_tangos_db:
                raise ImportError(
                    "Missing upstream package 'tangos' required to read uploaded tangos_db. "
                    "Install the 'cgm' managed environment (or run: pip install tangos)."
                ) from exc
            warnings.append(f"tangos not installed; skipped tangos progenitor query ({exc})")

    if tangos_installed and (run_tangos or has_tangos_db):
        if has_tangos_db:
            db_path, db_bytes = _confine_and_stat(
                tangos_raw, {".db", ".sqlite", ".sqlite3"}, 128_000_000, "Tangos SQLite DB", read_bytes=True
            )
            if not db_bytes.startswith(b"SQLite format 3\x00"):
                raise ValueError(f"{db_path.name} is not a valid SQLite 3 database file")
            with tempfile.TemporaryDirectory(prefix="cgs-tangos-") as tmpdir:
                tmp_db = Path(tmpdir) / "uploaded_tangos.db"
                tmp_db.write_bytes(db_bytes)
                tangos.init_db(f"sqlite:///{tmp_db}")
                sims = tangos.all_simulations()
                if not sims:
                    raise ValueError(f"Tangos database {db_path.name} contains zero simulations")
                sim0 = sims[0]
                ts_list = list(sim0.timesteps)
                if not ts_list:
                    raise ValueError(f"Tangos simulation {sim0.basename!r} contains zero timesteps")
                last_ts = ts_list[-1]
                halos_list = list(last_ts.halos)
                if not halos_list:
                    raise ValueError(f"Tangos timestep {last_ts.extension!r} contains zero halos")
                matched_h = next((h for h in halos_list if int(h.halo_number) == halo_id), None)
                if matched_h is None:
                    target_h = halos_list[0]
                    actual_hid = int(getattr(target_h, "halo_number", halo_id))
                    warnings.append(
                        f"Tangos halo_id={halo_id} not found in {last_ts.extension!r}; "
                        f"falling back to halo_id={actual_hid}"
                    )
                    if halo_selected is None:
                        halo_selected = actual_hid
                else:
                    target_h = matched_h
                tangos_source = f"uploaded_db:{db_path.name}"
                try:
                    z_arr, m2_arr = target_h.calculate_for_progenitors("z()", "M200")
                except Exception as exc:
                    warnings.append(f"Tangos progenitor M200 query failed ({exc}); mass unavailable")
                    z_arr, m2_arr = [], []
                for zi, m2 in zip(z_arr, m2_arr):
                    fz = fin(zi)
                    fm = fin(m2)
                    if fz is not None:
                        tangos_track.append({
                            "redshift": round(fz, 4),
                            "log_m200_msun": round(math.log10(fm), 4) if (fm is not None and fm > 0) else None,
                            "log_mstar_msun": None,
                        })
                tangos_executed = any(row["log_m200_msun"] is not None for row in tangos_track)
        else:
            with tempfile.TemporaryDirectory(prefix="cgs-tangos-") as tmpdir:
                db_file = Path(tmpdir) / "cgs_tangos_lab.db"
                tangos.init_db(f"sqlite:///{db_file}")
                session = tcore.get_default_session()
                sim_name = f"lab_{preset_id}_{seed}"
                sim = tcore.Simulation(sim_name)
                session.add(sim)
                dict_m200 = tcore.get_or_create_dictionary_item(session, "M200")
                dict_mstar = tcore.get_or_create_dictionary_item(session, "Mstar")
                dict_next = tcore.get_or_create_dictionary_item(session, "next")

                m200_0 = 10.0 ** log10_m200
                mstar_0 = 10.0 ** log10_mstar
                z_steps = [
                    redshift + (4.0 - redshift) * (1.0 - i / max(1, n_tree_steps - 1))
                    for i in range(n_tree_steps)
                ]
                halos_chain = []
                for idx, zi in enumerate(z_steps):
                    ts = tcore.TimeStep(sim, f"step_{idx:03d}")
                    ts.redshift = float(zi)
                    ts.time_gyr = 13.79 / ((1.0 + zi) ** 1.35)
                    session.add(ts)
                    n_dm = int(len(target.dm))
                    n_star = int(len(target.star))
                    n_gas = int(len(target.gas))
                    h_obj = tcore_halo.Halo(ts, halo_id, 0, 0, n_dm, n_star, n_gas)
                    session.add(h_obj)
                    dz = max(0.0, zi - redshift)
                    session.add(tcore.HaloProperty(h_obj, dict_m200, float(m200_0 * math.exp(-0.55 * dz))))
                    session.add(tcore.HaloProperty(h_obj, dict_mstar, float(mstar_0 * math.exp(-0.75 * dz))))
                    halos_chain.append(h_obj)
                for idx in range(len(halos_chain) - 1):
                    session.add(tcore.HaloLink(halos_chain[idx], halos_chain[idx + 1], dict_next, 1.0))
                session.commit()

                z_h = tangos.get_halo(f"{sim_name}/step_{n_tree_steps - 1:03d}/halo_{halo_id}")
                z_arr, m2_arr, ms_arr = z_h.calculate_for_progenitors("z()", "M200", "Mstar")
                for zi, m2, ms in zip(z_arr, m2_arr, ms_arr):
                    tangos_track.append({
                        "redshift": round(float(zi), 4),
                        "log_m200_msun": round(math.log10(max(float(m2), 1.0)), 4),
                        "log_mstar_msun": round(math.log10(max(float(ms), 1.0)), 4),
                    })
                tangos_executed = len(tangos_track) > 0
                tangos_source = "synthetic_progenitor_db"

    total_mass = float(np.sum(np.asarray(target["mass"].in_units("Msol"), dtype=float)))
    if _plot_data is not None:
        _plot_data["profile_rows"] = profile_rows
        _plot_data["tangos_track"] = tangos_track

    return {
        "toolkit": "pynbody-tangos",
        "engine": "pynbody+tangos" if tangos_executed else "pynbody",
        "pynbody_version": pb_version,
        "tangos_installed": tangos_installed,
        "tangos_version": tangos_version,
        "tangos_executed": tangos_executed,
        "tangos_source": tangos_source,
        "input_source": source_kind,
        "preset": preset_id if source_kind.startswith("preset:") else None,
        "alignment": align_mode,
        "alignment_method": alignment_method,
        "centering_method": centering_method,
        "center_shift_kpc": round(center_shift_kpc, 4),
        "halo_id": halo_selected if halo_selected is not None else halo_id,
        "n_particles": int(len(target)),
        "families": [str(f.name) for f in target.families()],
        "total_mass_msun": round(total_mass, 3),
        "axis_ratio_ba": ba,
        "axis_ratio_ca": ca,
        "triaxiality": triax,
        "spin_parameter": round(spin_param, 5) if spin_param is not None else None,
        "v_max_kms": round(v_max_kms, 3) if v_max_kms is not None else None,
        "r_vmax_kpc": r_vmax_kpc,
        "profile_bins": profile_rows,
        "tangos_track": tangos_track,
        "warnings": warnings,
    }


def _figure(res, png_path, plot_data=None):
    import math
    import numpy as np

    rows = res.get("profile_bins") or []
    track = res.get("tangos_track") or []
    plot_track = [t for t in track if t.get("redshift") is not None and t.get("log_m200_msun") is not None]
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        n_panels = 2 if plot_track else 1
        fig, axes = plt.subplots(1, n_panels, figsize=(4.6 * n_panels, 3.6), dpi=160)
        ax0 = axes[0] if n_panels == 2 else axes
        if rows:
            rs = [r["r_kpc"] for r in rows]
            vs = [r["v_circ_kms"] or 0.0 for r in rows]
            ax0.plot(rs, vs, "-o", color="#1f4e78", lw=1.7, ms=3.5, label=r"$v_{\rm circ}(r)$")
            ax0.set_xscale("log")
        ax0.set_xlabel("Radius r (kpc)")
        ax0.set_ylabel(r"$v_{\rm circ}$ (km/s)")
        ax0.set_title(f"pynbody {res['alignment']} profile")
        ax0.legend(frameon=False, fontsize=8)

        if plot_track and n_panels == 2:
            ax1 = axes[1]
            zs = [t["redshift"] for t in plot_track]
            m200s = [t["log_m200_msun"] for t in plot_track]
            ax1.plot(zs, m200s, "-s", color="#1b9e77", lw=1.6, ms=4, label=r"$\log_{10} M_{200}$")
            ax1.invert_xaxis()
            ax1.set_xlabel("Redshift z")
            ax1.set_ylabel(r"$\log_{10}(M / M_\odot)$")
            ax1.set_title("tangos progenitor growth")
            ax1.legend(frameon=False, fontsize=8)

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

    valid = [(r["r_kpc"], r["v_circ_kms"]) for r in rows if r["r_kpc"] and r["v_circ_kms"] is not None]
    if valid:
        xs = np.array([math.log10(max(r, 1e-3)) for r, _ in valid], dtype=float)
        ys = np.array([v for _, v in valid], dtype=float)
        x0, x1 = float(xs.min()), max(float(xs.max()), float(xs.min()) + 1e-6)
        y0, y1 = 0.0, max(float(ys.max()), 1.0)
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


def analyze(ctx, inputs, options):
    ctx.progress(None, f"running pynbody / tangos ({options['alignment']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("N-body / SPH snapshot analysis", "pynbody", res["pynbody_version"], module="pynbody")
    if res["tangos_executed"] and res["tangos_version"]:
        ctx.engine("SQLite merger-tree query", "tangos", res["tangos_version"], module="tangos")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Engine", res["engine"], ""],
        ["Input source", res["input_source"], ""],
        ["Alignment", res["alignment_method"], ""],
        ["Centering shift", res["center_shift_kpc"], "kpc"],
        ["Particles analyzed", res["n_particles"], ""],
        ["Total mass", res["total_mass_msun"], "M_sun"],
        ["Axis ratio b/a", res["axis_ratio_ba"], ""],
        ["Axis ratio c/a", res["axis_ratio_ca"], ""],
        ["Triaxiality T", res["triaxiality"], ""],
        ["Spin parameter", res["spin_parameter"], ""],
        ["V_max", res["v_max_kms"], "km/s"],
        ["Tangos steps", len(res["tangos_track"]), ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "pynbody / tangos summary")

    prof_cols = [
        {"id": "r_kpc", "label": "r", "unit": "kpc"},
        {"id": "density_msun_kpc3", "label": "rho", "unit": "M_sun/kpc^3"},
        {"id": "mass_enc_msun", "label": "M(<r)", "unit": "M_sun"},
        {"id": "v_circ_kms", "label": "v_circ", "unit": "km/s"},
    ]
    rel = ctx.write_json(
        "profile.json",
        _table(prof_cols, [[r[c["id"]] for c in prof_cols] for r in res["profile_bins"]]),
    )
    ctx.artifact("table", rel, "pynbody 3D radial profile")

    tr_cols = [
        {"id": "redshift", "label": "z"},
        {"id": "log_m200_msun", "label": "log10(M200 / M_sun)"},
        {"id": "log_mstar_msun", "label": "log10(M_* / M_sun)"},
    ]
    rel = ctx.write_json(
        "tangos_track.json",
        _table(tr_cols, [[r[c["id"]] for c in tr_cols] for r in res["tangos_track"]]),
    )
    ctx.artifact("table", rel, "tangos progenitor track")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.85, "plotting radial profile")
        try:
            _figure(res, ctx.out_dir / "profile.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/profile.png", "pynbody & tangos diagnostics")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "pynbody_version": res["pynbody_version"],
        "tangos_executed": res["tangos_executed"],
        "v_max_kms": res["v_max_kms"],
        "axis_ratio_ba": res["axis_ratio_ba"],
        "n_particles": res["n_particles"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with pynbody/tangos directly."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight pynbody / tangos lab run directly.\n\n'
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
        "    print('engine =', res['engine'], 'v_max =', res['v_max_kms'])\n"
    )
