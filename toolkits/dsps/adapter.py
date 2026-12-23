"""DSPS lab adapter: JAX cosmology, dust attenuation curves, and FSPS SSP rest-frame SEDs via dsps.

`preflight_ssp` and `compute` are self-contained (stdlib, numpy, jax, dsps) so the
exported run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_ssp(require_ssp=False, ssp_override=None):
    """Check whether DSPS FSPS SSP templates (ssp_data_fsps_v3.2_lgmet_age.h5) are available."""
    import os
    from pathlib import Path

    ssp_basename = "ssp_data_fsps_v3.2_lgmet_age.h5"
    candidates = []
    if ssp_override is not None and str(ssp_override).strip():
        candidates.append(("upload", Path(str(ssp_override).strip())))
    env_file = os.environ.get("CGS_DSPS_SSP_FILE", "").strip()
    if env_file:
        candidates.append(("CGS_DSPS_SSP_FILE", Path(env_file)))
    drn = os.environ.get("DSPS_DRN", "").strip()
    if drn:
        candidates.append(("DSPS_DRN", Path(drn) / ssp_basename))

    for source_label, cand in candidates:
        if cand.is_file():
            with cand.open("rb") as fh:
                magic = fh.read(8)
            if magic != b"\x89HDF\r\n\x1a\n":
                raise ValueError(
                    f"DSPS SSP template {cand.name!r} from {source_label} is not a valid HDF5 file"
                )
            return {
                "ok": True,
                "source": source_label,
                "path": str(cand.resolve()),
                "basename": cand.name,
                "reason": None,
            }

    msg = (
        f"DSPS SSP templates not found ({ssp_basename}). "
        "Upload ssp_templates or set CGS_DSPS_SSP_FILE / DSPS_DRN to run full SSP SED synthesis. "
        "In mode='auto', dsps runs JAX flat_wcdm cosmology and dust attenuation only."
    )
    if require_ssp:
        raise FileNotFoundError(msg)
    return {"ok": False, "source": None, "path": None, "basename": None, "reason": msg}


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute real upstream dsps + jax cosmology, dust attenuation, and optional SSP SED synthesis."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import dsps
            import dsps.cosmology.flat_wcdm as flat_wcdm
            import dsps.dust.att_curves as att_curves
            import jax
            import jax.numpy as jnp
            from dsps.constants import L_SUN_CGS
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'dsps' (or 'jax'). Install the 'jax' managed environment "
            "(or run: pip install dsps jax)."
        ) from exc

    try:
        dsps_version = meta.version("dsps")
    except Exception:
        dsps_version = str(getattr(dsps, "__version__", "installed"))
    try:
        jax_version = meta.version("jax")
    except Exception:
        jax_version = str(getattr(jax, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"sfh_table": str(inputs)}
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

    mode = str(opt.get("mode", "auto")).strip().lower()
    if mode not in ("auto", "cosmology_dust", "sps"):
        raise ValueError(f"Unsupported mode {mode!r}; expected auto, cosmology_dust, or sps")
    dust_law = str(opt.get("dust_law", "calzetti00")).strip().lower()
    if dust_law not in ("calzetti00", "calzetti", "sbl18"):
        raise ValueError(f"Unsupported dust_law {dust_law!r}; expected calzetti00 or sbl18")
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    redshift = float(opt.get("redshift", 0.5))
    a_v = float(opt.get("a_v", 0.3))
    dust_delta = float(opt.get("dust_delta", -0.2))
    uv_bump = float(opt.get("uv_bump", 2.0))
    lg_z_solar = float(opt.get("lg_z_solar", 0.0))
    tau_sfh_gyr = float(opt.get("tau_sfh_gyr", 2.0))
    log_mstar_formed = float(opt.get("log_mstar_formed", 10.5))
    omega_m = float(opt.get("omega_m", 0.3111))
    w0 = float(opt.get("w0", -1.0))
    wa = float(opt.get("wa", 0.0))
    h = float(opt.get("h", 0.6766))

    for pname, val in (
        ("redshift", redshift),
        ("a_v", a_v),
        ("dust_delta", dust_delta),
        ("uv_bump", uv_bump),
        ("lg_z_solar", lg_z_solar),
        ("tau_sfh_gyr", tau_sfh_gyr),
        ("log_mstar_formed", log_mstar_formed),
        ("omega_m", omega_m),
        ("w0", w0),
        ("wa", wa),
        ("h", h),
    ):
        if not math.isfinite(val):
            raise ValueError(f"dsps parameter {pname!r} must be finite")

    if not (0.0 <= redshift <= 20.0):
        raise ValueError("redshift must be in [0.0, 20.0]")
    if not (0.0 <= a_v <= 10.0):
        raise ValueError("a_v must be in [0.0, 10.0]")
    if not (-1.2 <= dust_delta <= 0.6):
        raise ValueError("dust_delta must be in [-1.2, 0.6]")
    if not (0.0 <= uv_bump <= 6.0):
        raise ValueError("uv_bump must be in [0.0, 6.0]")
    if not (-2.5 <= lg_z_solar <= 0.6):
        raise ValueError("lg_z_solar must be in [-2.5, 0.6]")
    if not (0.05 <= tau_sfh_gyr <= 15.0):
        raise ValueError("tau_sfh_gyr must be in [0.05, 15.0]")
    if not (6.0 <= log_mstar_formed <= 12.5):
        raise ValueError("log_mstar_formed must be in [6.0, 12.5]")
    if not (0.05 <= omega_m <= 0.95):
        raise ValueError("omega_m must be in [0.05, 0.95]")
    if not (-2.5 <= w0 <= -0.2):
        raise ValueError("w0 must be in [-2.5, -0.2]")
    if not (-2.0 <= wa <= 2.0):
        raise ValueError("wa must be in [-2.0, 2.0]")
    if not (0.4 <= h <= 1.0):
        raise ValueError("h must be in [0.4, 1.0]")

    def _scalar(val):
        arr = np.asarray(jax.device_get(val), dtype=float).ravel()
        if arr.size == 0 or not math.isfinite(float(arr[0])):
            raise ValueError("Non-finite scalar returned by dsps")
        return float(arr[0])

    def _parse_sfh_table(raw_text):
        lines = raw_text.splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        t_idx = None
        sfr_idx = None
        t_vals = []
        sfr_vals = []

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
                        "SFH table must begin with a header row naming t_gyr and sfr_msun_yr"
                    )
                except ValueError as exc:
                    if "SFH table must begin" in str(exc):
                        raise
                header = [_norm_col(c) for c in parts]
                for cand in ("t_gyr", "cosmic_time_gyr", "time_gyr", "age_gyr", "t"):
                    if cand in header:
                        t_idx = header.index(cand)
                        break
                for cand in ("sfr_msun_yr", "sfr", "sfr_msun_per_yr"):
                    if cand in header:
                        sfr_idx = header.index(cand)
                        break
                if t_idx is None or sfr_idx is None:
                    raise ValueError(
                        f"SFH table header {header} lacks required time (t_gyr) and SFR (sfr_msun_yr) columns"
                    )
                continue

            if len(parts) <= max(t_idx, sfr_idx):
                raise ValueError(f"SFH table row {line_no} has too few columns")
            tv = float(parts[t_idx])
            sv = float(parts[sfr_idx])
            if not (math.isfinite(tv) and math.isfinite(sv)):
                raise ValueError(f"SFH table row {line_no} contains non-finite values")
            if tv <= 0.0:
                raise ValueError(f"SFH table row {line_no} time t_gyr ({tv}) must be > 0")
            if sv < 0.0:
                raise ValueError(f"SFH table row {line_no} SFR ({sv}) must be >= 0")
            t_vals.append(tv)
            sfr_vals.append(sv)

        if len(t_vals) < 2:
            raise ValueError(f"SFH table contains {len(t_vals)} rows (need at least 2 time samples)")
        pairs = sorted(zip(t_vals, sfr_vals), key=lambda item: item[0])
        t_sorted = [p[0] for p in pairs]
        sfr_sorted = [p[1] for p in pairs]
        if any(b <= a for a, b in zip(t_sorted[:-1], t_sorted[1:])):
            raise ValueError("SFH table t_gyr values must be strictly increasing without duplicates")
        return t_sorted, sfr_sorted

    log(f"Running dsps {dsps_version} (JAX {jax_version}) at z={redshift}")
    t_obs_gyr = _scalar(flat_wcdm.age_at_z(redshift, omega_m, w0, wa, h))
    t_z0_gyr = _scalar(flat_wcdm.age_at_z(0.0, omega_m, w0, wa, h))
    lookback_gyr = max(0.0, t_z0_gyr - t_obs_gyr)

    wave_grid_um = [0.15, 0.22, 0.28, 0.36, 0.44, 0.55, 0.66, 0.80, 1.25, 1.65, 2.20]
    wave_jnp = jnp.asarray(wave_grid_um, dtype=jnp.float32)
    rv = 4.05
    if dust_law in ("calzetti00", "calzetti"):
        k_jnp = att_curves.calzetti00_k_lambda(wave_jnp)
        dust_law_name = "calzetti00"
    else:
        k_jnp = att_curves.sbl18_k_lambda(wave_jnp, uv_bump, dust_delta)
        dust_law_name = "sbl18"

    k_vals = [float(x) for x in np.asarray(jax.device_get(k_jnp), dtype=float).ravel()]
    attenuation_curve = []
    for w_um, k_lam in zip(wave_grid_um, k_vals):
        atten_mag = max(0.0, a_v * k_lam / rv)
        attenuation_curve.append({
            "wave_um": round(w_um, 4),
            "k_lambda": round(k_lam, 4),
            "atten_mag": round(atten_mag, 5),
            "transmission": round(math.pow(10.0, -0.4 * atten_mag), 6),
        })

    sfh_raw = inputs_map.get("sfh_table")
    if sfh_raw is not None and str(sfh_raw).strip():
        sfh_path, sfh_bytes = _confine_and_stat(
            sfh_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "SFH table", read_bytes=True
        )
        t_sfh, sfr_sfh = _parse_sfh_table(sfh_bytes.decode("utf-8"))
        sfh_source = f"uploaded:{sfh_path.name}"
    else:
        n_sfh = 48
        t_min = min(0.05, 0.05 * t_obs_gyr)
        t_arr = np.linspace(t_min, max(t_obs_gyr, t_min + 0.1), n_sfh)
        raw_sfr = (t_arr / tau_sfh_gyr) * np.exp(-t_arr / tau_sfh_gyr)
        raw_m = float(np.trapezoid(raw_sfr * 1e9, t_arr) if hasattr(np, "trapezoid") else np.trapz(raw_sfr * 1e9, t_arr))
        scale = (10.0 ** log_mstar_formed) / max(raw_m, 1e-12)
        t_sfh = [round(float(x), 5) for x in t_arr]
        sfr_sfh = [round(float(x * scale), 6) for x in raw_sfr]
        sfh_source = "delayed_tau_model"

    t_arr_f = np.asarray(t_sfh, dtype=float)
    sfr_arr_f = np.asarray(sfr_sfh, dtype=float)
    sfr_obs_msun_yr = float(np.interp(t_obs_gyr, t_arr_f, sfr_arr_f))
    if t_obs_gyr <= float(t_arr_f[0]):
        mstar_formed_msun = 0.0
    else:
        if t_obs_gyr < float(t_arr_f[-1]):
            mask = t_arr_f < t_obs_gyr
            t_int = np.append(t_arr_f[mask], t_obs_gyr)
            sfr_int = np.append(sfr_arr_f[mask], sfr_obs_msun_yr)
        else:
            t_int = t_arr_f
            sfr_int = sfr_arr_f
        mstar_formed_msun = float(
            np.trapezoid(sfr_int * 1e9, t_int)
            if hasattr(np, "trapezoid")
            else np.trapz(sfr_int * 1e9, t_int)
        )

    ssp_raw = inputs_map.get("ssp_templates")
    ssp_confined_path = None
    if ssp_raw is not None and str(ssp_raw).strip():
        ssp_confined_path, _ = _confine_and_stat(
            ssp_raw, {".h5", ".hdf5"}, 256_000_000, "DSPS SSP template HDF5", read_bytes=False
        )

    ssp_status = preflight_ssp(
        require_ssp=(mode == "sps"),
        ssp_override=str(ssp_confined_path) if ssp_confined_path is not None else None,
    )

    sed_samples = []
    ssp_file_name = None
    upstream_scope = "cosmology_dust"
    sps_note = ssp_status["reason"] or "SSP synthesis skipped in cosmology_dust mode"
    z_sun_fsps = 0.019

    if mode != "cosmology_dust" and ssp_status["ok"]:
        ssp_path_str = ssp_status["path"]
        ssp_file_name = ssp_status["basename"]
        ssp = dsps.load_ssp_templates(ssp_path_str)
        lg_z = lg_z_solar + math.log10(z_sun_fsps)
        sed = dsps.calc_rest_sed_sfh_table_lognormal_mdf(
            jnp.asarray(t_sfh, dtype=jnp.float32),
            jnp.asarray(sfr_sfh, dtype=jnp.float32),
            lg_z,
            0.2,
            ssp.ssp_lgmet,
            ssp.ssp_lg_age_gyr,
            ssp.ssp_flux,
            t_obs_gyr,
        )
        wave_a = np.asarray(ssp.ssp_wave, dtype=float)
        lnu = np.asarray(jax.device_get(sed.rest_sed), dtype=float) * float(L_SUN_CGS)
        if dust_law_name == "calzetti00":
            k_sed = np.asarray(
                jax.device_get(att_curves.calzetti00_k_lambda(jnp.asarray(wave_a / 1.0e4, dtype=jnp.float32))),
                dtype=float,
            )
        else:
            k_sed = np.asarray(
                jax.device_get(att_curves.sbl18_k_lambda(jnp.asarray(wave_a / 1.0e4, dtype=jnp.float32), uv_bump, dust_delta)),
                dtype=float,
            )
        atten_sed = np.maximum(a_v * k_sed / rv, 0.0)
        keep = np.unique(np.linspace(0, wave_a.size - 1, min(160, wave_a.size)).astype(int))
        for idx in keep:
            l_val = float(lnu[idx])
            if not (math.isfinite(l_val) and l_val > 0.0):
                continue
            log_int = math.log10(l_val)
            log_att = log_int - 0.4 * float(atten_sed[idx])
            sed_samples.append({
                "wave_rest_a": round(float(wave_a[idx]), 3),
                "log10_lnu_intrinsic": round(log_int, 5),
                "log10_lnu_attenuated": round(log_att, 5),
            })
        upstream_scope = "sps"
        sps_note = f"dsps.calc_rest_sed_sfh_table_lognormal_mdf using {ssp_file_name}"

    if _plot_data is not None:
        _plot_data["attenuation_curve"] = attenuation_curve
        _plot_data["t_sfh"] = t_sfh
        _plot_data["sfr_sfh"] = sfr_sfh
        _plot_data["sed_samples"] = sed_samples

    return {
        "toolkit": "dsps",
        "dsps_version": dsps_version,
        "jax_version": jax_version,
        "mode": mode,
        "upstream_scope": upstream_scope,
        "redshift": round(redshift, 5),
        "t_obs_gyr": round(t_obs_gyr, 6),
        "t_z0_gyr": round(t_z0_gyr, 6),
        "lookback_gyr": round(lookback_gyr, 6),
        "dust_law": dust_law_name,
        "a_v": round(a_v, 4),
        "sfh_source": sfh_source,
        "sfh_samples": len(t_sfh),
        "mstar_formed_msun": round(mstar_formed_msun, 3),
        "sfr_at_t_obs_msun_yr": round(sfr_obs_msun_yr, 5),
        "ssp_file": ssp_file_name,
        "sps_note": sps_note,
        "attenuation_curve": attenuation_curve,
        "sed_samples": sed_samples,
    }


def _figure(res, png_path, plot_data=None):
    import numpy as np

    att = res.get("attenuation_curve") or []
    sed = res.get("sed_samples") or []
    t_sfh = (plot_data or {}).get("t_sfh") or []
    sfr_sfh = (plot_data or {}).get("sfr_sfh") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.2, 3.7), dpi=160)
        if att:
            ws = [a["wave_um"] for a in att]
            ts = [a["transmission"] for a in att]
            ax0.plot(ws, ts, "-o", color="#1f4e78", lw=1.7, ms=4, label=f"{res['dust_law']} (A_V={res['a_v']:.2f})")
            ax0.set_xscale("log")
        ax0.set_xlabel(r"Rest wavelength ($\mu$m)")
        ax0.set_ylabel("Dust transmission")
        ax0.set_title("DSPS dust attenuation curve")
        ax0.legend(frameon=False, fontsize=8)

        if sed:
            w_a = [s["wave_rest_a"] for s in sed]
            ax1.plot(w_a, [s["log10_lnu_intrinsic"] for s in sed], "--", color="#7570b3", lw=1.2, label="Intrinsic")
            ax1.plot(w_a, [s["log10_lnu_attenuated"] for s in sed], "-", color="#d95f02", lw=1.5, label="Attenuated")
            ax1.set_xscale("log")
            ax1.set_xlabel(r"Rest wavelength ($\AA$)")
            ax1.set_ylabel(r"$\log_{10}(L_\nu / {\rm erg\,s^{-1}\,Hz^{-1}})$")
            ax1.set_title("DSPS SSP rest-frame SED")
            ax1.legend(frameon=False, fontsize=8)
        elif t_sfh and sfr_sfh:
            ax1.plot(t_sfh, sfr_sfh, "-", color="#1b9e77", lw=1.7, label="SFH")
            ax1.set_xlabel("Cosmic time (Gyr)")
            ax1.set_ylabel(r"SFR ($M_\odot$/yr)")
            ax1.set_title(f"SFH (z={res['redshift']:.2f}, t_obs={res['t_obs_gyr']:.2f} Gyr)")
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
    if att:
        xs = np.array([a["wave_um"] for a in att], dtype=float)
        ys = np.array([a["transmission"] for a in att], dtype=float)
        x0, x1 = float(xs.min()), max(float(xs.max()), float(xs.min()) + 1e-6)
        pw = w_px - pad_l - pad_r
        ph = h_px - pad_t - pad_b
        pts = [
            (
                int(round(pad_l + (xv - x0) / (x1 - x0) * pw)),
                int(round(h_px - pad_b - max(0.0, min(1.0, yv)) * ph)),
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


def synthesize(ctx, inputs, options):
    ctx.progress(None, f"running dsps + jax (z={options['redshift']}, {options['dust_law']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("differentiable SPS / cosmology", "dsps", res["dsps_version"], module="dsps", jax=res["jax_version"])
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Upstream scope", res["upstream_scope"], ""],
        ["Redshift z", res["redshift"], ""],
        ["Cosmic age t_obs", res["t_obs_gyr"], "Gyr"],
        ["Lookback time", res["lookback_gyr"], "Gyr"],
        ["Dust law", res["dust_law"], ""],
        ["A_V", res["a_v"], "mag"],
        ["SFH source", res["sfh_source"], ""],
        ["Formed mass", res["mstar_formed_msun"], "M_sun"],
        ["SFR(t_obs)", res["sfr_at_t_obs_msun_yr"], "M_sun/yr"],
        ["SSP file", res["ssp_file"] or "(none — cosmology + dust only)", ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "DSPS summary diagnostics")

    att_cols = [
        {"id": "wave_um", "label": "Wavelength", "unit": "um"},
        {"id": "k_lambda", "label": "$k(\\lambda)$"},
        {"id": "atten_mag", "label": "$A(\\lambda)$", "unit": "mag"},
        {"id": "transmission", "label": "Transmission"},
    ]
    rel = ctx.write_json(
        "attenuation.json",
        _table(att_cols, [[r[c["id"]] for c in att_cols] for r in res["attenuation_curve"]]),
    )
    ctx.artifact("table", rel, "DSPS dust attenuation curve")

    sed_cols = [
        {"id": "wave_rest_a", "label": "Rest wavelength", "unit": "A"},
        {"id": "log10_lnu_intrinsic", "label": "log10(L_nu intrinsic)"},
        {"id": "log10_lnu_attenuated", "label": "log10(L_nu attenuated)"},
    ]
    rel = ctx.write_json(
        "sed.json",
        _table(sed_cols, [[r[c["id"]] for c in sed_cols] for r in res["sed_samples"]]),
    )
    ctx.artifact("table", rel, "DSPS SSP rest-frame SED")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.85, "plotting DSPS diagnostics")
        try:
            _figure(res, ctx.out_dir / "dsps.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/dsps.png", "DSPS cosmology, dust & SED")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "dsps_version": res["dsps_version"],
        "jax_version": res["jax_version"],
        "upstream_scope": res["upstream_scope"],
        "t_obs_gyr": res["t_obs_gyr"],
        "mstar_formed_msun": res["mstar_formed_msun"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with dsps and jax directly."""
    src = inspect.getsource(preflight_ssp) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight DSPS (JAX) lab run directly.\n\n'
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
        "    print('t_obs_gyr =', res['t_obs_gyr'], 'scope =', res['upstream_scope'])\n"
    )
