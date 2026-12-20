"""GalaPy lab adapter: panchromatic UV-to-radio SED synthesis via galapy-fit.

`preflight_galapy` and `compute` are self-contained (stdlib, numpy, galapy) so the
exported run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_galapy(require_db=False):
    """Verify upstream galapy-fit is importable and report galapy-download-database instructions."""
    import contextlib
    import importlib.metadata as meta
    import io
    import os
    import sys
    from pathlib import Path

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import galapy
    except ImportError as exc:
        raise ImportError(
            "needs galapy-fit (import 'galapy'), not installed. Install the 'sed' managed "
            "environment (or run: pip install galapy-fit && galapy-download-database)."
        ) from exc

    galapy_version = None
    for dist_name in ("galapy-fit", "galapy"):
        try:
            ver = meta.version(dist_name)
            if ver:
                galapy_version = str(ver)
                break
        except Exception:
            pass
    if not galapy_version:
        galapy_version = str(getattr(galapy, "__version__", "installed"))

    db_note = (
        "GalaPy model database files are missing. Run `galapy-download-database` in the `sed` "
        "managed environment (e.g., `galapy-download-database` populates ~/.galapy) to enable "
        "full galapy.Galaxy.GXY panchromatic SED synthesis."
    )

    def _resolve_db_root(candidate_dir):
        if not candidate_dir.is_dir():
            return None
        nested_ssp = candidate_dir / "galapy_database" / "SSP"
        if nested_ssp.is_dir() and any(nested_ssp.rglob("*.dat")):
            return candidate_dir
        direct_ssp = candidate_dir / "SSP"
        if candidate_dir.name == "galapy_database" and direct_ssp.is_dir() and any(direct_ssp.rglob("*.dat")):
            return candidate_dir.parent
        return None

    env_db = os.environ.get("GALAPY_DB", "").strip()
    if env_db:
        db_dir = Path(env_db)
        datapath_root = _resolve_db_root(db_dir)
        if datapath_root is None:
            if require_db:
                raise FileNotFoundError(
                    f"{db_note} (Checked GALAPY_DB={db_dir.name!r} for galapy_database/SSP/*.dat tables.)"
                )
            return {
                "galapy_version": galapy_version,
                "database_hint": db_note,
                "env_checked": True,
                "env_has_files": False,
            }
        rc = getattr(galapy, "rcParams", None)
        if isinstance(rc, dict):
            cur = list(rc.get("datapath") or [])
            root_str = str(datapath_root)
            if root_str not in cur:
                rc["datapath"] = [root_str, *cur]
            csp_mod = sys.modules.get("galapy.CompositeStellarPopulation")
            if csp_mod is not None and hasattr(csp_mod, "list_ssp_libs"):
                csp_mod._SSP_LIB = dict(zip(*csp_mod.list_ssp_libs(True)))
        return {
            "galapy_version": galapy_version,
            "database_hint": db_note,
            "env_checked": True,
            "env_has_files": True,
        }

    rc = getattr(galapy, "rcParams", None)
    if isinstance(rc, dict):
        rc_paths = list(rc.get("datapath") or [str(Path.home() / ".galapy")])
        has_files = any(_resolve_db_root(Path(str(dp))) is not None for dp in rc_paths)
        if not has_files:
            if require_db:
                raise FileNotFoundError(
                    f"{db_note} (Checked galapy.rcParams['datapath'] for galapy_database/SSP/*.dat tables.)"
                )
            return {
                "galapy_version": galapy_version,
                "database_hint": db_note,
                "env_checked": True,
                "env_has_files": False,
            }
        return {
            "galapy_version": galapy_version,
            "database_hint": db_note,
            "env_checked": True,
            "env_has_files": True,
        }

    return {
        "galapy_version": galapy_version,
        "database_hint": db_note,
        "env_checked": False,
        "env_has_files": None,
    }


def compute(inputs, opt, log=print, _plot_data=None):
    """Execute upstream galapy.Galaxy.GXY panchromatic SED or galapy.Cosmology.CSM + SFH."""
    import contextlib
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    mode = str(opt.get("mode", "auto")).strip().lower()
    if mode not in ("auto", "sed", "cosmology_sfh"):
        raise ValueError(f"Unsupported mode {mode!r}; expected auto, sed, or cosmology_sfh")

    sfh_kind = str(opt.get("sfh_kind", "in_situ")).strip().lower()
    sfh_map = {
        "in_situ": "insitu",
        "insitu": "insitu",
        "delayed_exponential": "delayedexp",
        "delayedexp": "delayedexp",
        "delayed": "delayedexp",
        "log_normal": "lognormal",
        "lognormal": "lognormal",
    }
    if sfh_kind not in sfh_map:
        raise ValueError(
            f"Unsupported sfh_kind {sfh_kind!r}; expected in_situ, delayed_exponential, or log_normal"
        )
    sfh_model = sfh_map[sfh_kind]

    cosmology_name = str(opt.get("cosmology", "Planck18")).strip()
    if cosmology_name not in ("Planck18", "Planck15", "WMAP9"):
        raise ValueError(f"Unsupported cosmology {cosmology_name!r}; expected Planck18, Planck15, or WMAP9")

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    redshift = float(opt.get("redshift", 2.0))
    age_gyr = float(opt.get("age_gyr", 0.5))
    tau_star_gyr = float(opt.get("tau_star_gyr", 0.3))
    psi_max = float(opt.get("psi_max_msun_yr", 50.0))

    for pname, val in (
        ("redshift", redshift),
        ("age_gyr", age_gyr),
        ("tau_star_gyr", tau_star_gyr),
        ("psi_max_msun_yr", psi_max),
    ):
        if not math.isfinite(val):
            raise ValueError(f"GalaPy parameter {pname!r} must be finite")

    if not (1.0e-4 <= redshift <= 15.0):
        raise ValueError("redshift must be in [0.0001, 15.0]")
    if not (0.01 <= age_gyr <= 13.5):
        raise ValueError("age_gyr must be in [0.01, 13.5]")
    if not (0.01 <= tau_star_gyr <= 10.0):
        raise ValueError("tau_star_gyr must be in [0.01, 10.0]")
    if not (1.0e-3 <= psi_max <= 1.0e5):
        raise ValueError("psi_max_msun_yr must be in [0.001, 100000.0]")

    pre = preflight_galapy(require_db=(mode == "sed"))
    galapy_version = pre["galapy_version"]
    db_hint = pre["database_hint"]

    if isinstance(inputs, (str, Path)):
        inputs_map = {"observations": str(inputs)}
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

    def _parse_photometry(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []

        def _norm(c):
            return re.sub(r"[^a-z0-9_]+", "", c.strip().lower())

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
                    raise ValueError("Observations table must begin with a header row (e.g. wave_um, f_nu_mjy)")
                except ValueError as exc:
                    if "Observations table must begin" in str(exc):
                        raise
                header = [_norm(c) for c in parts]
                continue
            if len(parts) != len(header):
                raise ValueError(f"Observations row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            wk = next((k for k in ("wave_um", "lambda_um", "lambda_obs_um", "wavelength_um", "wavelength_a", "wave_a") if k in rmap), None)
            fk = next((k for k in ("f_nu_mjy", "fnu_mjy", "flux_mjy", "flux_ujy", "f_nu_ujy", "flux") if k in rmap), None)
            if wk is None or fk is None:
                raise ValueError(f"Observations header {header} must contain wavelength and flux columns")
            ek = next((k for k in ("err_mjy", "f_nu_err_mjy", "fnu_err_mjy", "flux_err_mjy", "err_ujy", "err", "sigma") if k in rmap), None)
            bk = next((k for k in ("band", "filter", "name", "id") if k in rmap), None)
            w_val = float(rmap[wk])
            if wk in ("wavelength_a", "wave_a"):
                w_val = w_val / 1.0e4
            f_val = float(rmap[fk])
            if fk in ("flux_ujy", "f_nu_ujy"):
                f_val = f_val * 1.0e-3
            e_val = float(rmap[ek]) if ek is not None else (0.1 * max(abs(f_val), 1.0e-6))
            if ek == "err_ujy":
                e_val = e_val * 1.0e-3
            if not (math.isfinite(w_val) and w_val > 0.0):
                raise ValueError(f"Observations row {line_no} wavelength must be finite and > 0")
            if not (math.isfinite(f_val) and f_val > 0.0):
                raise ValueError(f"Observations row {line_no} flux must be finite and > 0")
            if not (math.isfinite(e_val) and e_val > 0.0):
                raise ValueError(f"Observations row {line_no} error must be finite and > 0")
            b_name = rmap[bk] if bk else f"band_{len(rows) + 1}"
            rows.append({
                "band": b_name,
                "wave_um": round(w_val, 5),
                "obs_f_nu_mjy": round(f_val, 6),
                "obs_err_mjy": round(e_val, 6),
            })
        if not rows:
            raise ValueError("Observations table contains zero valid photometry rows")
        return rows

    obs_rows = []
    obs_source = None
    obs_raw = inputs_map.get("observations")
    if obs_raw is not None and str(obs_raw).strip():
        obs_name, obs_bytes = _read_confined_bytes(
            obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Observed photometry table"
        )
        try:
            obs_text = obs_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Observed photometry table must be UTF-8 text: {exc}") from exc
        obs_rows = _parse_photometry(obs_text)
        obs_source = f"uploaded:{obs_name}"

    quiet = io.StringIO()
    age_yr = age_gyr * 1.0e9
    tau_star_yr = tau_star_gyr * 1.0e9
    amp_key = "psi_max" if sfh_model == "insitu" else "psi_norm"

    log(f"Running galapy-fit {galapy_version} (mode={mode}, sfh={sfh_model}, z={redshift})")

    gxy_error = None
    sed_samples = []
    photometry_comparison = []
    d_l_mpc = None
    sfr_now_msun_yr = None
    chi2_val = None
    reduced_chi2 = None
    upstream_scope = "cosmology_sfh"
    database_available = False
    database_note = db_hint

    if mode == "auto" and pre.get("env_checked") and not pre.get("env_has_files"):
        log(f"galapy GXY database unavailable; running galapy.Cosmology.CSM + SFH. {db_hint}")
    elif mode in ("auto", "sed"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                from galapy.Galaxy import GXY

                gxy = GXY(age=age_yr, redshift=redshift, sfh={"model": sfh_model})
                gxy.set_parameters(
                    age=age_yr,
                    redshift=redshift,
                    sfh={amp_key: psi_max, "tau_star": tau_star_yr},
                )
                wl_obs_a = np.asarray(gxy.wl(obs=True), dtype=float)
                sed_mjy = np.asarray(gxy.get_SED(), dtype=float)

            mask = np.isfinite(wl_obs_a) & np.isfinite(sed_mjy) & (wl_obs_a > 0.0)
            wl_um = wl_obs_a[mask] / 1.0e4
            flux_mjy = np.maximum(sed_mjy[mask], 0.0)
            if wl_um.size < 8:
                raise ValueError("galapy.Galaxy.GXY returned fewer than 8 valid SED bins")

            order = np.argsort(wl_um)
            wl_um = wl_um[order]
            flux_mjy = flux_mjy[order]

            if obs_rows:
                chi2_acc = 0.0
                for row in obs_rows:
                    mod_f = float(np.interp(row["wave_um"], wl_um, flux_mjy))
                    resid = (row["obs_f_nu_mjy"] - mod_f) / row["obs_err_mjy"]
                    chi2_acc += resid * resid
                    photometry_comparison.append({
                        "band": row["band"],
                        "wave_um": row["wave_um"],
                        "obs_f_nu_mjy": row["obs_f_nu_mjy"],
                        "obs_err_mjy": row["obs_err_mjy"],
                        "model_f_nu_mjy": round(mod_f, 6),
                        "residual_sigma": round(resid, 4),
                    })
                chi2_val = round(chi2_acc, 4)
                reduced_chi2 = round(chi2_acc / max(1, len(obs_rows)), 4)

            if wl_um.size > 160:
                idx = np.linspace(0, wl_um.size - 1, 160, dtype=int)
                wl_sample = wl_um[idx]
                flux_sample = flux_mjy[idx]
            else:
                wl_sample = wl_um
                flux_sample = flux_mjy

            sed_samples = [
                {"lambda_obs_um": round(float(w), 5), "f_nu_mjy": float(f"{float(f):.6e}")}
                for w, f in zip(wl_sample, flux_sample)
            ]
            upstream_scope = "gxy_sed"
            database_available = True
            database_note = "galapy.Galaxy.GXY panchromatic SED synthesized using installed GalaPy database"
        except Exception as exc:
            gxy_error = str(exc)
            if mode == "sed":
                raise FileNotFoundError(
                    f"{db_hint} (galapy.Galaxy.GXY failed: {gxy_error})"
                ) from exc
            log(f"galapy GXY database unavailable ({gxy_error}); running galapy.Cosmology.CSM + SFH. {db_hint}")

    # Always compute real upstream Cosmology.CSM and StarFormationHistory.SFH diagnostics
    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        from galapy.Cosmology import CSM
        from galapy.StarFormationHistory import SFH

        csm = CSM(cosmology_name)
        dl_raw = float(csm.DL(redshift))
        if not math.isfinite(dl_raw) or dl_raw <= 0.0:
            raise ValueError(f"Non-finite luminosity distance from galapy.Cosmology.CSM: {dl_raw}")
        d_l_mpc = round(dl_raw, 3)

        sfh_obj = SFH(model=sfh_model)
        sfh_obj.set_parameters(**{amp_key: psi_max, "tau_star": tau_star_yr})
        sfr_raw = float(sfh_obj(age_yr))
        if not math.isfinite(sfr_raw):
            raise ValueError(f"Non-finite SFR from galapy.StarFormationHistory.SFH: {sfr_raw}")
        sfr_now_msun_yr = round(max(0.0, sfr_raw), 6)

        t_grid_gyr = np.linspace(0.01, age_gyr, 32)
        sfh_curve = []
        for tg in t_grid_gyr:
            sv = max(0.0, float(sfh_obj(float(tg) * 1.0e9)))
            sfh_curve.append({"t_gyr": round(float(tg), 4), "sfr_msun_yr": round(sv, 6)})

    if _plot_data is not None:
        _plot_data["sed_samples"] = sed_samples
        _plot_data["photometry"] = photometry_comparison
        _plot_data["sfh_curve"] = sfh_curve

    return {
        "toolkit": "galapy",
        "galapy_version": galapy_version,
        "mode": mode,
        "upstream_scope": upstream_scope,
        "database_available": database_available,
        "database_note": database_note,
        "sfh_kind": sfh_kind,
        "sfh_model": sfh_model,
        "cosmology": cosmology_name,
        "redshift": round(redshift, 5),
        "age_gyr": round(age_gyr, 5),
        "tau_star_gyr": round(tau_star_gyr, 5),
        "psi_max_msun_yr": round(psi_max, 5),
        "luminosity_distance_mpc": d_l_mpc,
        "sfr_msun_yr": sfr_now_msun_yr,
        "observations_source": obs_source,
        "observation_count": len(obs_rows),
        "chi2": chi2_val,
        "reduced_chi2": reduced_chi2,
        "sed_point_count": len(sed_samples),
        "sed_samples": sed_samples,
        "photometry": photometry_comparison,
        "sfh_curve": sfh_curve,
    }


def _figure(res, png_path, plot_data=None):
    import math
    import numpy as np

    sed = res.get("sed_samples") or []
    phot = res.get("photometry") or []
    sfh = res.get("sfh_curve") or []

    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.4, 3.8), dpi=150)
        if sed:
            xs = [p["lambda_obs_um"] for p in sed if p["f_nu_mjy"] > 0]
            ys = [p["f_nu_mjy"] for p in sed if p["f_nu_mjy"] > 0]
            if xs:
                ax0.loglog(xs, ys, "-", color="#1f4e78", lw=1.6, label="GalaPy GXY SED")
            if phot:
                px = [p["wave_um"] for p in phot]
                py = [p["obs_f_nu_mjy"] for p in phot]
                pe = [p["obs_err_mjy"] for p in phot]
                ax0.errorbar(px, py, yerr=pe, fmt="o", ms=4, color="#d95f02", label="Observations")
            ax0.set_xlabel(r"Observed wavelength ($\mu$m)")
            ax0.set_ylabel(r"$F_\nu$ (mJy)")
            ax0.set_title(f"GalaPy SED (z={res['redshift']:.2f})")
            ax0.legend(frameon=False, fontsize=8)
        else:
            ax0.text(
                0.5,
                0.5,
                "GXY SED skipped\n(run galapy-download-database)",
                ha="center",
                va="center",
                transform=ax0.transAxes,
                fontsize=9,
            )
            ax0.set_title("GalaPy SED (database absent)")

        if sfh:
            ax1.plot([p["t_gyr"] for p in sfh], [p["sfr_msun_yr"] for p in sfh], "-", color="#1b9e77", lw=1.7)
        ax1.set_xlabel("Age (Gyr)")
        ax1.set_ylabel(r"SFR ($M_\odot$/yr)")
        ax1.set_title(f"SFH ({res['sfh_model']}, D_L={res['luminosity_distance_mpc']:.1f} Mpc)")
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
    valid = [(p["lambda_obs_um"], p["f_nu_mjy"]) for p in sed if p["f_nu_mjy"] > 0]
    if valid:
        xs = np.array([math.log10(x) for x, _ in valid], dtype=float)
        ys = np.array([math.log10(y) for _, y in valid], dtype=float)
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


def synthesize(ctx, inputs, options):
    ctx.progress(None, f"running galapy-fit (mode={options['mode']}, z={options['redshift']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("panchromatic SED / cosmology", "galapy-fit", res["galapy_version"], module="galapy")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Upstream scope", res["upstream_scope"], ""],
        ["Database available", str(res["database_available"]).lower(), ""],
        ["SFH model", res["sfh_model"], ""],
        ["Redshift z", res["redshift"], ""],
        ["Luminosity distance D_L", res["luminosity_distance_mpc"], "Mpc"],
        ["SFR(age)", res["sfr_msun_yr"], "M_sun/yr"],
        ["SED sample points", res["sed_point_count"], ""],
        ["Reduced chi2", res["reduced_chi2"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "GalaPy summary")

    sed_cols = [
        {"id": "lambda_obs_um", "label": "Observed wavelength", "unit": "um"},
        {"id": "f_nu_mjy", "label": "F_nu", "unit": "mJy"},
    ]
    rel = ctx.write_json(
        "sed.json",
        _table(sed_cols, [[r[c["id"]] for c in sed_cols] for r in res["sed_samples"]]),
    )
    ctx.artifact("table", rel, "GalaPy panchromatic SED")

    phot_cols = [
        {"id": "band", "label": "Band"},
        {"id": "wave_um", "label": "Wavelength", "unit": "um"},
        {"id": "obs_f_nu_mjy", "label": "Observed F_nu", "unit": "mJy"},
        {"id": "model_f_nu_mjy", "label": "Model F_nu", "unit": "mJy"},
        {"id": "residual_sigma", "label": "Residual", "unit": "sigma"},
    ]
    rel = ctx.write_json(
        "photometry.json",
        _table(phot_cols, [[r[c["id"]] for c in phot_cols] for r in res["photometry"]]),
    )
    ctx.artifact("table", rel, "GalaPy photometry comparison")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.88, "plotting GalaPy SED & SFH")
        try:
            _figure(res, ctx.out_dir / "galapy.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/galapy.png", "GalaPy SED & SFH")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "galapy_version": res["galapy_version"],
        "upstream_scope": res["upstream_scope"],
        "database_available": res["database_available"],
        "luminosity_distance_mpc": res["luminosity_distance_mpc"],
        "sfr_msun_yr": res["sfr_msun_yr"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with galapy-fit directly."""
    src = inspect.getsource(preflight_galapy) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight GalaPy lab run directly.\n\n'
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
        "    print('scope =', res['upstream_scope'], 'D_L =', res['luminosity_distance_mpc'])\n"
    )
