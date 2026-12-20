"""PIANISTpy lab adapter: anisotropic equilibrium halo DF solver and 6D IC sampler.

`compute` is the whole science path and imports only stdlib, numpy, jax, and pianistpy.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Solve anisotropic spherical equilibrium halo and sample 6D N-body ICs via pianistpy."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    profile_name = str(opt.get("profile", "nfw")).strip().lower()
    if profile_name not in ("nfw", "hernquist", "plummer", "dehnen"):
        raise ValueError(f"Unsupported profile {profile_name!r}; expected nfw, hernquist, plummer, or dehnen")

    aniso_name = str(opt.get("anisotropy", "osipkov_merritt")).strip().lower()
    if aniso_name not in ("osipkov_merritt", "isotropic", "cuddeford"):
        raise ValueError(
            f"Unsupported anisotropy {aniso_name!r}; expected osipkov_merritt, isotropic, or cuddeford"
        )

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    mass_msun = float(opt.get("mass_msun", 1.0e12))
    r_s_kpc = float(opt.get("r_s_kpc", 16.0))
    dehnen_gamma = float(opt.get("dehnen_gamma", 1.0))
    r_a_kpc = float(opt.get("r_a_kpc", 25.0))
    beta_0 = float(opt.get("beta_0", 0.0))
    r_t_kpc = float(opt.get("r_t_kpc", 220.0))
    n_particles = int(opt.get("n_particles", 600))
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("mass_msun", mass_msun),
        ("r_s_kpc", r_s_kpc),
        ("dehnen_gamma", dehnen_gamma),
        ("r_a_kpc", r_a_kpc),
        ("beta_0", beta_0),
        ("r_t_kpc", r_t_kpc),
    ):
        if not math.isfinite(val):
            raise ValueError(f"PIANISTpy parameter {pname!r} must be finite")

    if not (1.0e6 <= mass_msun <= 1.0e16):
        raise ValueError("mass_msun must be in [1e6, 1e16]")
    if not (0.1 <= r_s_kpc <= 500.0):
        raise ValueError("r_s_kpc must be in [0.1, 500.0]")
    if not (0.0 <= dehnen_gamma < 2.0):
        raise ValueError("dehnen_gamma must be in [0.0, 2.0)")
    if not (0.1 <= r_a_kpc <= 2000.0):
        raise ValueError("r_a_kpc must be in [0.1, 2000.0]")
    if not (-0.95 <= beta_0 <= 0.95):
        raise ValueError("beta_0 must be in [-0.95, 0.95]")
    if not (1.0 <= r_t_kpc <= 5000.0) or r_t_kpc <= r_s_kpc:
        raise ValueError("r_t_kpc must be in [1.0, 5000.0] and strictly greater than r_s_kpc")
    if not (64 <= n_particles <= 4000):
        raise ValueError("n_particles must be in [64, 4000]")
    if not (0 <= seed <= 2_147_483_647):
        raise ValueError("seed must be in [0, 2147483647]")

    gamma_inner = {"nfw": 1.0, "hernquist": 1.0, "plummer": 0.0, "dehnen": dehnen_gamma}[profile_name]
    if aniso_name == "cuddeford" and gamma_inner < 2.0 * beta_0 - 1.0e-9:
        raise ValueError(
            f"Cuddeford cusp-slope inequality violated: inner slope gamma ({gamma_inner:.2f}) "
            f"must be >= 2 * beta_0 ({2.0 * beta_0:.2f})"
        )

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import jax
            import pianistpy as pp
    except ImportError as exc:
        raise ImportError(
            "needs pianistpy (or 'jax'), not installed. Install the 'jax' managed "
            "environment (or run: pip install pianistpy jax)."
        ) from exc

    try:
        pp_version = meta.version("pianistpy")
    except Exception:
        pp_version = str(getattr(pp, "__version__", "installed"))
    try:
        jax_version = meta.version("jax")
    except Exception:
        jax_version = str(getattr(jax, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"kinematics_table": str(inputs)}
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

    def _parse_kinematics_table(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []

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
            if len(parts) < 2:
                continue
            if header is None:
                try:
                    float(parts[0])
                    raise ValueError("Kinematics table must begin with a header row (e.g. r_kpc, sigma_kms)")
                except ValueError as exc:
                    if "Kinematics table must begin" in str(exc):
                        raise
                header = [_norm(c) for c in parts]
                continue
            if len(parts) != len(header):
                raise ValueError(f"Kinematics row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            rk = next((k for k in ("r_kpc", "r", "radius_kpc") if k in rmap), None)
            sk = next((k for k in ("sigma_kms", "sigma_los_kms", "v_rms_kms", "sigma") if k in rmap), None)
            if rk is None or sk is None:
                raise ValueError(f"Kinematics header {header} must contain r_kpc and sigma_kms columns")
            rv = float(rmap[rk])
            sv = float(rmap[sk])
            if not (math.isfinite(rv) and rv > 0.0 and math.isfinite(sv) and sv >= 0.0):
                raise ValueError(f"Kinematics row {line_no} has invalid r_kpc or sigma_kms")
            rows.append({"r_kpc": round(rv, 4), "obs_sigma_kms": round(sv, 4)})
        if not rows:
            raise ValueError("Kinematics table contains zero valid rows")
        return rows

    obs_kinematics = []
    kinematics_source = None
    kin_raw = inputs_map.get("kinematics_table")
    if kin_raw is not None and str(kin_raw).strip():
        kin_name, kin_bytes = _read_confined_bytes(
            kin_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Kinematics table"
        )
        try:
            kin_text = kin_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Kinematics table must be UTF-8 text: {exc}") from exc
        obs_kinematics = _parse_kinematics_table(kin_text)
        kinematics_source = f"uploaded:{kin_name}"

    log(f"Running pianistpy {pp_version} (JAX {jax_version}, profile={profile_name}, aniso={aniso_name}, N={n_particles})")

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        if profile_name == "nfw":
            profile = pp.DoublePowerLaw.nfw()
        elif profile_name == "hernquist":
            profile = pp.DoublePowerLaw.hernquist()
        elif profile_name == "plummer":
            profile = pp.DoublePowerLaw.plummer()
        else:
            profile = pp.DoublePowerLaw(rho_alpha=1.0, rho_beta=4.0, rho_gamma=dehnen_gamma)

        if aniso_name == "isotropic":
            anisotropy = pp.Anisotropy()
        else:
            beta_c = beta_0 if aniso_name == "cuddeford" else 0.0
            anisotropy = pp.Anisotropy(beta_c=beta_c, r_a=r_a_kpc / r_s_kpc, kind="I")

        model = pp.solve(pp.Component(profile, anisotropy), pp.Truncation(r_t=r_t_kpc / r_s_kpc))
        sampled = pp.Sampler(model).sample(n_particles, seed=seed)

    m_ref = float(profile.mass(10.0)) if profile_name == "nfw" else float(profile.mass_total)
    if not (math.isfinite(m_ref) and m_ref > 0.0):
        raise ValueError(f"Invalid reference profile mass from pianistpy: {m_ref}")

    g_kpc_kms2_msun = 4.3009172706e-6
    m_unit = mass_msun / m_ref
    v_unit = math.sqrt(g_kpc_kms2_msun * m_unit / r_s_kpc)

    pos = np.asarray(sampled.position, dtype=float) * r_s_kpc
    vel = np.asarray(sampled.velocity, dtype=float) * v_unit
    mass = np.asarray(sampled.mass, dtype=float).ravel() * m_unit

    if pos.ndim != 2 or pos.shape[1] != 3 or vel.shape != pos.shape or mass.size != pos.shape[0]:
        raise ValueError("pianistpy returned unexpected particle array shapes")

    r = np.linalg.norm(pos, axis=1)
    r_safe = np.maximum(r, 1.0e-12)
    v_r = np.sum(pos * vel, axis=1) / r_safe
    v_sq = np.sum(vel * vel, axis=1)
    v_t = np.sqrt(np.maximum(v_sq - v_r * v_r, 0.0))
    r_xy = np.hypot(pos[:, 0], pos[:, 1])
    on_axis = r_xy <= 1.0e-12 * r_safe
    r_xy_safe = np.where(on_axis, 1.0, r_xy)
    e_theta = np.stack([
        np.where(on_axis, 1.0, (pos[:, 0] * pos[:, 2]) / (r_safe * r_xy_safe)),
        np.where(on_axis, 0.0, (pos[:, 1] * pos[:, 2]) / (r_safe * r_xy_safe)),
        np.where(on_axis, 0.0, -r_xy / r_safe),
    ], axis=1)
    e_phi = np.stack([
        np.where(on_axis, 0.0, -pos[:, 1] / r_xy_safe),
        np.where(on_axis, 1.0, pos[:, 0] / r_xy_safe),
        np.zeros_like(r_safe),
    ], axis=1)
    v_theta = np.sum(vel * e_theta, axis=1)
    v_phi = np.sum(vel * e_phi, axis=1)

    total_mass = float(np.sum(mass))
    if not math.isfinite(total_mass) or total_mass <= 0.0:
        raise ValueError("Non-finite or non-positive total sampled mass from pianistpy")

    kinetic = 0.5 * float(np.sum(mass * v_sq))
    v_rms = math.sqrt(float(np.sum(mass * v_sq)) / total_mass)

    order = np.argsort(r)
    r_sorted = r_safe[order]
    m_sorted = mass[order]
    m_enc = np.cumsum(m_sorted) - 0.5 * m_sorted
    potential = -g_kpc_kms2_msun * float(np.sum(m_sorted * m_enc / r_sorted))
    virial_ratio = (2.0 * kinetic / abs(potential)) if abs(potential) > 0.0 else 0.0

    cum_m = np.cumsum(m_sorted)
    half_idx = int(np.searchsorted(cum_m, 0.5 * total_mass))
    half_idx = min(max(half_idx, 0), len(r_sorted) - 1)
    r_half = float(r_sorted[half_idx])

    virial = {
        "total_mass_msun": float(f"{total_mass:.6e}"),
        "half_mass_radius_kpc": round(r_half, 5),
        "r_max_kpc": round(float(np.max(r)), 5),
        "v_rms_kms": round(v_rms, 4),
        "kinetic_energy_msun_kms2": float(f"{kinetic:.6e}"),
        "potential_energy_msun_kms2": float(f"{potential:.6e}"),
        "virial_ratio_2t_over_w": round(virial_ratio, 5),
    }

    # Build radial dispersion shells (quantile bins so each shell is well-populated)
    n_shells = min(12, max(4, n_particles // 40))
    edges = np.quantile(r, np.linspace(0.0, 1.0, n_shells + 1))
    edges[0] = max(float(edges[0]) * 0.999, 1.0e-6)
    edges[-1] = float(edges[-1]) * 1.001
    shells = []
    for b_idx in range(n_shells):
        mask = (r >= edges[b_idx]) & (r < edges[b_idx + 1])
        if not np.any(mask):
            continue
        r_mid = float(np.median(r[mask]))
        sr_sq = float(np.var(v_r[mask]))
        st_sq = float(np.var(v_theta[mask]) + np.var(v_phi[mask]))
        sr = math.sqrt(max(sr_sq, 0.0))
        st = math.sqrt(max(st_sq, 0.0))
        s1d = float(math.sqrt(np.mean(v_sq[mask]) / 3.0))
        beta_sh = 1.0 - st_sq / max(2.0 * sr_sq, 1.0e-9)
        m_enc_sh = float(np.sum(mass[r <= edges[b_idx + 1]]))
        shells.append({
            "r_mid_kpc": round(r_mid, 4),
            "n_particles": int(np.sum(mask)),
            "sigma_r_kms": round(sr, 4),
            "sigma_t_kms": round(st, 4),
            "sigma_1d_kms": round(s1d, 4),
            "beta_anisotropy": round(max(-5.0, min(1.0, beta_sh)), 4),
            "m_enc_msun": float(f"{m_enc_sh:.5e}"),
        })

    kinematics_comparison = []
    if obs_kinematics and shells:
        sh_r = np.array([s["r_mid_kpc"] for s in shells], dtype=float)
        sh_s = np.array([s["sigma_1d_kms"] for s in shells], dtype=float)
        for row in obs_kinematics:
            mod_s = float(np.interp(row["r_kpc"], sh_r, sh_s))
            kinematics_comparison.append({
                "r_kpc": row["r_kpc"],
                "obs_sigma_kms": row["obs_sigma_kms"],
                "model_sigma_1d_kms": round(mod_s, 4),
                "residual_kms": round(row["obs_sigma_kms"] - mod_s, 4),
            })

    particles_sample = []
    keep_n = min(150, pos.shape[0])
    for i in range(keep_n):
        particles_sample.append({
            "x_kpc": round(float(pos[i, 0]), 5),
            "y_kpc": round(float(pos[i, 1]), 5),
            "z_kpc": round(float(pos[i, 2]), 5),
            "vx_kms": round(float(vel[i, 0]), 4),
            "vy_kms": round(float(vel[i, 1]), 4),
            "vz_kms": round(float(vel[i, 2]), 4),
            "r_kpc": round(float(r[i]), 5),
            "v_r_kms": round(float(v_r[i]), 4),
            "v_t_kms": round(float(v_t[i]), 4),
        })

    validation = getattr(model, "validation", None)
    validation_tier = getattr(validation, "tier", None)

    if _plot_data is not None:
        _plot_data["shells"] = shells
        _plot_data["kinematics_comparison"] = kinematics_comparison

    return {
        "toolkit": "pianistpy",
        "pianistpy_version": pp_version,
        "jax_version": jax_version,
        "profile": profile_name,
        "anisotropy": aniso_name,
        "validation_tier": str(validation_tier) if validation_tier is not None else None,
        "n_particles": int(pos.shape[0]),
        "mass_msun": mass_msun,
        "r_s_kpc": r_s_kpc,
        "r_a_kpc": r_a_kpc,
        "r_t_kpc": r_t_kpc,
        "virial": virial,
        "kinematics_source": kinematics_source,
        "kinematics_comparison": kinematics_comparison,
        "shells": shells,
        "particles_sample": particles_sample,
    }


def _figure(res, png_path, plot_data=None):
    import numpy as np

    shells = res.get("shells") or []
    comp = res.get("kinematics_comparison") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.4, 3.8), dpi=150)
        if shells:
            rs = [s["r_mid_kpc"] for s in shells]
            ax0.semilogx(rs, [s["sigma_r_kms"] for s in shells], "-o", ms=4, color="#1f4e78", label=r"$\sigma_r$")
            ax0.semilogx(rs, [s["sigma_1d_kms"] for s in shells], "--s", ms=3, color="#1b9e77", label=r"$\sigma_{\rm 1D}$")
        if comp:
            ax0.semilogx([c["r_kpc"] for c in comp], [c["obs_sigma_kms"] for c in comp], "D", ms=5, color="#d95f02", label="Uploaded sigma")
        ax0.set_xlabel("Radius r (kpc)")
        ax0.set_ylabel("Velocity dispersion (km/s)")
        ax0.set_title(f"PIANISTpy {res['profile']} / {res['anisotropy']}")
        ax0.legend(frameon=False, fontsize=8)

        if shells:
            ax1.semilogx([s["r_mid_kpc"] for s in shells], [s["beta_anisotropy"] for s in shells], "-o", ms=4, color="#7570b3")
        ax1.axhline(0.0, color="#94a3b8", ls=":", lw=1.0)
        ax1.set_xlabel("Radius r (kpc)")
        ax1.set_ylabel(r"Anisotropy $\beta(r)$")
        ax1.set_title(f"2T/|W| = {res['virial']['virial_ratio_2t_over_w']:.3f}")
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
    if shells:
        xs = np.array([s["r_mid_kpc"] for s in shells], dtype=float)
        ys = np.array([s["sigma_1d_kms"] for s in shells], dtype=float)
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


def sample(ctx, inputs, options):
    ctx.progress(None, f"running pianistpy + jax ({options['profile']} / {options['anisotropy']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("anisotropic equilibrium halo", "pianistpy", res["pianistpy_version"], module="pianistpy", jax=res["jax_version"])
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    vir = res["virial"]
    sum_rows = [
        ["Profile", res["profile"], ""],
        ["Anisotropy", res["anisotropy"], ""],
        ["Validation tier", res["validation_tier"] or "N/A", ""],
        ["Sampled particles", res["n_particles"], ""],
        ["Total mass", vir["total_mass_msun"], "Msun"],
        ["Half-mass radius", vir["half_mass_radius_kpc"], "kpc"],
        ["RMS velocity", vir["v_rms_kms"], "km/s"],
        ["Virial ratio 2T/|W|", vir["virial_ratio_2t_over_w"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "PIANISTpy virial summary")

    sh_cols = [
        {"id": "r_mid_kpc", "label": "r_mid", "unit": "kpc"},
        {"id": "n_particles", "label": "N"},
        {"id": "sigma_r_kms", "label": "sigma_r", "unit": "km/s"},
        {"id": "sigma_t_kms", "label": "sigma_t", "unit": "km/s"},
        {"id": "sigma_1d_kms", "label": "sigma_1D", "unit": "km/s"},
        {"id": "beta_anisotropy", "label": "beta"},
        {"id": "m_enc_msun", "label": "M(<r)", "unit": "Msun"},
    ]
    rel = ctx.write_json(
        "shells.json",
        _table(sh_cols, [[r[c["id"]] for c in sh_cols] for r in res["shells"]]),
    )
    ctx.artifact("table", rel, "PIANISTpy radial shells")

    p_cols = [
        {"id": "x_kpc", "label": "x", "unit": "kpc"},
        {"id": "y_kpc", "label": "y", "unit": "kpc"},
        {"id": "z_kpc", "label": "z", "unit": "kpc"},
        {"id": "vx_kms", "label": "vx", "unit": "km/s"},
        {"id": "vy_kms", "label": "vy", "unit": "km/s"},
        {"id": "vz_kms", "label": "vz", "unit": "km/s"},
        {"id": "r_kpc", "label": "r", "unit": "kpc"},
    ]
    rel = ctx.write_json(
        "particles.json",
        _table(p_cols, [[r[c["id"]] for c in p_cols] for r in res["particles_sample"]]),
    )
    ctx.artifact("table", rel, "PIANISTpy 6D particle sample")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.88, "plotting PIANISTpy dispersion & anisotropy")
        try:
            _figure(res, ctx.out_dir / "pianistpy.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/pianistpy.png", "PIANISTpy radial kinematics")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "pianistpy_version": res["pianistpy_version"],
        "jax_version": res["jax_version"],
        "n_particles": res["n_particles"],
        "virial_ratio_2t_over_w": vir["virial_ratio_2t_over_w"],
        "half_mass_radius_kpc": vir["half_mass_radius_kpc"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with pianistpy and jax directly."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight PIANISTpy (JAX) lab run directly.\n\n'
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
        "    print('N =', res['n_particles'], '2T/|W| =', res['virial']['virial_ratio_2t_over_w'])\n"
    )
