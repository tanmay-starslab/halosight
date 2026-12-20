"""PHOEBE lab adapter: eclipsing binary Roche geometry, light curves, and radial velocities via phoebe.

`compute` is the whole science path and imports only stdlib, numpy, and phoebe.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run PHOEBE 2 binary synthesis (LC + RV) and optionally compare against uploaded observations."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import numpy as np

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import phoebe
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'phoebe'. Install the 'dyn' managed environment "
            "(or run: pip install phoebe)."
        ) from exc

    try:
        phoebe_version = meta.version("phoebe")
    except Exception:
        phoebe_version = str(getattr(phoebe, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"observations": str(inputs)}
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

    def _confine_input_path(raw_path, allowed_exts, max_bytes, label):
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
        if p.is_symlink() and not roots:
            parent_res = p.parent.resolve()
            if not resolved.is_relative_to(parent_res):
                raise ValueError(f"{label} symlink {p.name!r} escapes its parent directory")

        flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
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
        finally:
            os.close(fd)

        if resolved.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {resolved.suffix!r})"
            )
        return resolved

    morphology = str(opt["morphology"]).strip().lower()
    if morphology not in ("detached", "semi_detached", "contact"):
        raise ValueError(f"Unsupported morphology {morphology!r}; expected detached, semi_detached, or contact")

    passband = str(opt["passband"]).strip()
    if passband not in ("Johnson:V", "Kepler:mean", "Bolometric:900-40000"):
        raise ValueError(
            f"Unsupported passband {passband!r}; expected Johnson:V, Kepler:mean, or Bolometric:900-40000"
        )

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    period_days = float(opt["period_days"])
    q = float(opt["mass_ratio_q"])
    sma_rsun = float(opt["sma_rsun"])
    r1_rsun = float(opt["r1_rsun"])
    r2_rsun = float(opt.get("r2_rsun", 1.2))
    fillout_factor = float(opt.get("fillout_factor", 0.25))
    teff1_k = float(opt["teff1_k"])
    teff2_k = float(opt["teff2_k"])
    incl_deg = float(opt["inclination_deg"])
    ecc = float(opt.get("eccentricity", 0.0))
    omega_deg = float(opt.get("omega_deg", 90.0))
    gamma_kms = float(opt.get("gamma_kms", 0.0))
    ld1_u1 = float(opt.get("ld1_u1", 0.36))
    ld1_u2 = float(opt.get("ld1_u2", 0.26))
    ld2_u1 = float(opt.get("ld2_u1", 0.42))
    ld2_u2 = float(opt.get("ld2_u2", 0.24))
    third_light = float(opt.get("third_light", 0.0))
    include_reflection = bool(opt.get("include_reflection", True))
    n_phases = int(opt.get("n_phases", 101))
    ntriangles = int(opt.get("ntriangles", 400))

    for pname, val in (
        ("period_days", period_days),
        ("mass_ratio_q", q),
        ("sma_rsun", sma_rsun),
        ("r1_rsun", r1_rsun),
        ("r2_rsun", r2_rsun),
        ("fillout_factor", fillout_factor),
        ("teff1_k", teff1_k),
        ("teff2_k", teff2_k),
        ("inclination_deg", incl_deg),
        ("eccentricity", ecc),
        ("omega_deg", omega_deg),
        ("gamma_kms", gamma_kms),
        ("ld1_u1", ld1_u1),
        ("ld1_u2", ld1_u2),
        ("ld2_u1", ld2_u1),
        ("ld2_u2", ld2_u2),
        ("third_light", third_light),
    ):
        if not math.isfinite(val):
            raise ValueError(f"PHOEBE parameter {pname!r} must be finite")

    if period_days <= 0.0 or period_days > 10000.0:
        raise ValueError(f"period_days ({period_days}) must be in (0, 10000]")
    if q <= 0.0 or q > 1.0:
        raise ValueError(f"mass_ratio_q ({q}) must be in (0, 1.0]")
    if sma_rsun <= 0.0 or sma_rsun > 5000.0:
        raise ValueError(f"sma_rsun ({sma_rsun}) must be in (0, 5000]")
    if r1_rsun <= 0.0 or r2_rsun <= 0.0:
        raise ValueError("Stellar radii r1_rsun and r2_rsun must be > 0")
    if teff1_k < 1000.0 or teff1_k > 80000.0 or teff2_k < 1000.0 or teff2_k > 80000.0:
        raise ValueError("Effective temperatures must be within [1000, 80000] K")
    if incl_deg < 5.0 or incl_deg > 90.0:
        raise ValueError(f"inclination_deg ({incl_deg}) must be within [5, 90] deg")
    if ecc < 0.0 or ecc >= 0.9:
        raise ValueError(f"eccentricity ({ecc}) must be within [0, 0.9)")
    if third_light < 0.0 or third_light >= 1.0:
        raise ValueError(f"third_light ({third_light}) must be within [0, 1)")
    if morphology == "contact":
        if fillout_factor <= 0.0 or fillout_factor >= 1.0:
            raise ValueError(f"fillout_factor ({fillout_factor}) must be in (0, 1) for contact binaries")
        if ecc != 0.0:
            raise ValueError("Contact binaries require circular orbits (eccentricity = 0.0)")
    elif morphology == "detached":
        if r1_rsun + r2_rsun >= sma_rsun * (1.0 - ecc):
            raise ValueError(
                f"Detached stars overlap at periastron: R1+R2 ({r1_rsun + r2_rsun:.2f}) >= a(1-e) ({sma_rsun * (1.0 - ecc):.2f})"
            )
    if n_phases < 25 or n_phases > 512:
        raise ValueError(f"n_phases ({n_phases}) must be within [25, 512]")
    if ntriangles < 100 or ntriangles > 5000:
        raise ValueError(f"ntriangles ({ntriangles}) must be within [100, 5000]")

    def _parse_observations(path_obj):
        raw_lines = path_obj.read_text(encoding="utf-8").splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows = []
        for line_no, raw_line in enumerate(raw_lines, start=1):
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
            if not rows and header is None:
                try:
                    float(parts[0])
                    is_hdr = False
                except ValueError:
                    is_hdr = True
                if is_hdr:
                    header = [c.lower().replace("-", "_") for c in parts]
                    continue
            if header is not None:
                if len(parts) != len(header):
                    raise ValueError(f"Observation row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                ph_k = next((k for k in ("phase", "phi", "orbital_phase") if k in rmap), None)
                fl_k = next((k for k in ("flux", "flux_norm", "norm_flux") if k in rmap), None)
                rv1_k = next((k for k in ("rv1_kms", "rv1", "rv_primary") if k in rmap), None)
                rv2_k = next((k for k in ("rv2_kms", "rv2", "rv_secondary") if k in rmap), None)
                err_k = next((k for k in ("err", "flux_err", "error", "sigma") if k in rmap), None)
                rve_k = next((k for k in ("err_kms", "rv_err", "rv_err_kms") if k in rmap), None)
                if ph_k is None or (fl_k is None and rv1_k is None and rv2_k is None):
                    raise ValueError("Observation header must include phase and flux or rv1_kms/rv2_kms")
                try:
                    ph = float(rmap[ph_k])
                    fl = float(rmap[fl_k]) if fl_k is not None else None
                    rv1 = float(rmap[rv1_k]) if rv1_k is not None else None
                    rv2 = float(rmap[rv2_k]) if rv2_k is not None else None
                    err = float(rmap[err_k]) if err_k is not None else (0.005 if fl is not None else None)
                    rve = float(rmap[rve_k]) if rve_k is not None else (2.0 if (rv1 is not None or rv2 is not None) else None)
                except ValueError as exc:
                    raise ValueError(f"Non-numeric observation on row {line_no}: {line!r}") from exc
            else:
                try:
                    ph = float(parts[0])
                    fl = float(parts[1])
                    err = float(parts[2]) if len(parts) >= 3 else 0.005
                    rv1 = None
                    rv2 = None
                    rve = None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric observation on row {line_no}: {line!r}") from exc
            if not math.isfinite(ph):
                raise ValueError(f"Observation row {line_no} has non-finite phase")
            if fl is not None and not math.isfinite(fl):
                raise ValueError(f"Observation row {line_no} has non-finite flux")
            if err is not None and (not math.isfinite(err) or err <= 0.0):
                raise ValueError(f"Observation row {line_no} flux error must be > 0")
            if rve is not None and (not math.isfinite(rve) or rve <= 0.0):
                raise ValueError(f"Observation row {line_no} RV error must be > 0")
            rows.append({"phase": ph, "flux": fl, "err": err, "rv1_kms": rv1, "rv2_kms": rv2, "err_kms": rve})
        if not rows:
            raise ValueError("Observed EB table contains zero valid rows")
        return rows

    obs_raw = inputs_map.get("observations")
    obs_rows = None
    if obs_raw is not None and str(obs_raw).strip():
        obs_path = _confine_input_path(obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Observed LC/RV table")
        obs_rows = _parse_observations(obs_path)

    phases = np.linspace(-0.5, 0.5, n_phases)
    times = phases * period_days

    log(f"phoebe {phoebe_version}: morphology={morphology}, passband={passband}, P={period_days:.3f} d, q={q:.2f}")

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        if hasattr(phoebe, "logger"):
            try:
                phoebe.logger(clevel="ERROR")
            except Exception:
                pass
        if hasattr(phoebe, "progressbars_off"):
            try:
                phoebe.progressbars_off()
            except Exception:
                pass

        if morphology == "contact":
            b = phoebe.default_binary(contact_binary=True)
            b.flip_constraint("fillout_factor@contact_envelope", solve_for="requiv@primary")
        else:
            b = phoebe.default_binary()
            if morphology == "semi_detached":
                b.add_constraint("semidetached", "secondary")

        b.set_value("period@binary", period_days)
        b.set_value("q@binary", q)
        b.set_value("sma@binary", sma_rsun)
        b.set_value("incl@binary", incl_deg)
        if morphology != "contact":
            b.set_value("ecc@binary", ecc)
            b.set_value("per0@binary", omega_deg)
        b.set_value("vgamma@system", gamma_kms)

        b.set_value("teff@primary", teff1_k)
        b.set_value("teff@secondary", teff2_k)
        if morphology == "detached":
            b.set_value("requiv@primary", r1_rsun)
            b.set_value("requiv@secondary", r2_rsun)
        elif morphology == "semi_detached":
            b.set_value("requiv@primary", r1_rsun)
        elif morphology == "contact":
            b.set_value("fillout_factor@contact_envelope", fillout_factor)

        b.add_dataset("lc", compute_times=times, passband=passband, dataset="lc01")
        b.add_dataset("rv", compute_times=times, dataset="rv01")

        def _set_opt(qual, val):
            try:
                b.set_value(qual, value=val)
            except Exception:
                pass

        _set_opt("atm@primary", "blackbody")
        _set_opt("atm@secondary", "blackbody")
        _set_opt("ntriangles@primary", ntriangles)
        _set_opt("ntriangles@secondary", ntriangles)
        _set_opt("l3_mode@lc01", "fraction")
        _set_opt("l3_frac@lc01", third_light)
        _set_opt("ld_mode@primary@lc01", "manual")
        _set_opt("ld_func@primary@lc01", "quadratic")
        _set_opt("ld_coeffs@primary@lc01", [ld1_u1, ld1_u2])
        _set_opt("ld_mode@secondary@lc01", "manual")
        _set_opt("ld_func@secondary@lc01", "quadratic")
        _set_opt("ld_coeffs@secondary@lc01", [ld2_u1, ld2_u2])
        _set_opt("ld_mode@primary@rv01", "manual")
        _set_opt("ld_func@primary@rv01", "quadratic")
        _set_opt("ld_coeffs@primary@rv01", [ld1_u1, ld1_u2])
        _set_opt("ld_mode@secondary@rv01", "manual")
        _set_opt("ld_func@secondary@rv01", "quadratic")
        _set_opt("ld_coeffs@secondary@rv01", [ld2_u1, ld2_u2])
        _set_opt("ld_mode_bol@primary", "manual")
        _set_opt("ld_mode_bol@secondary", "manual")

        irrad_method = "horvat" if include_reflection else "none"
        b.run_compute(irrad_method=irrad_method, model="eb_model")

        fluxes_raw = np.asarray(b.get_value("fluxes@lc01@eb_model"), dtype=float)
        rv1_arr = np.asarray(b.get_value("rvs@primary@rv01@eb_model"), dtype=float)
        rv2_arr = np.asarray(b.get_value("rvs@secondary@rv01@eb_model"), dtype=float)

    finite_fl = fluxes_raw[np.isfinite(fluxes_raw) & (fluxes_raw > 0.0)]
    if finite_fl.size == 0:
        raise RuntimeError("PHOEBE returned non-finite or non-positive fluxes")
    q75 = float(np.percentile(finite_fl, 75))
    ooe = finite_fl[finite_fl >= q75 * 0.995]
    norm_flux = max(float(np.median(ooe)) if ooe.size > 0 else float(np.max(finite_fl)), 1.0e-12)
    flux_norm = np.maximum(fluxes_raw / norm_flux, 1.0e-6)

    def _cyclic_dist(a, b_val):
        dp = abs(a - b_val)
        return min(dp, abs(1.0 - dp))

    sec_phase = 0.5 + (2.0 * ecc * math.cos(math.radians(omega_deg))) / math.pi
    sec_wrapped = sec_phase - 1.0 if sec_phase > 0.5 else sec_phase
    depth_win = min(0.15, 0.45 * min(sec_phase, 1.0 - sec_phase))
    pri_cands = [float(f) for ph, f in zip(phases, flux_norm) if _cyclic_dist(float(ph), 0.0) <= depth_win]
    sec_cands = [float(f) for ph, f in zip(phases, flux_norm) if _cyclic_dist(float(ph), sec_wrapped) <= depth_win]
    pri_min = min(pri_cands) if pri_cands else 1.0
    sec_min = min(sec_cands) if sec_cands else 1.0

    pri_depth = round(max(0.0, 1.0 - pri_min), 6)
    sec_depth = round(max(0.0, 1.0 - sec_min), 6)
    k1_kms = round(0.5 * float(np.max(rv1_arr) - np.min(rv1_arr)), 3)
    k2_kms = round(0.5 * float(np.max(rv2_arr) - np.min(rv2_arr)), 3)

    curves = [
        {
            "phase": round(float(ph), 5),
            "flux_norm": round(float(fl), 6),
            "delta_mag": round(-2.5 * math.log10(max(float(fl), 1.0e-6)), 6),
            "rv1_kms": round(float(r1), 3),
            "rv2_kms": round(float(r2), 3),
        }
        for ph, fl, r1, r2 in zip(phases, flux_norm, rv1_arr, rv2_arr)
    ]

    obs_comparison = None
    if obs_rows:
        lc_diffs = []
        lc_chi2 = []
        rv_diffs = []
        rv_chi2 = []
        for row in obs_rows:
            ph_wrap = ((row["phase"] + 0.5) % 1.0) - 0.5
            mod_fl = float(np.interp(ph_wrap, phases, flux_norm))
            mod_r1 = float(np.interp(ph_wrap, phases, rv1_arr))
            mod_r2 = float(np.interp(ph_wrap, phases, rv2_arr))
            if row["flux"] is not None:
                d = row["flux"] - mod_fl
                lc_diffs.append(d)
                if row["err"] is not None:
                    lc_chi2.append((d / row["err"]) ** 2)
            if row["rv1_kms"] is not None:
                d1 = row["rv1_kms"] - mod_r1
                rv_diffs.append(d1)
                if row["err_kms"] is not None:
                    rv_chi2.append((d1 / row["err_kms"]) ** 2)
            if row["rv2_kms"] is not None:
                d2 = row["rv2_kms"] - mod_r2
                rv_diffs.append(d2)
                if row["err_kms"] is not None:
                    rv_chi2.append((d2 / row["err_kms"]) ** 2)
        obs_comparison = {
            "n_lc_points": len(lc_diffs),
            "n_rv_points": len(rv_diffs),
            "lc_rms": round(math.sqrt(sum(d * d for d in lc_diffs) / len(lc_diffs)), 6) if lc_diffs else None,
            "lc_reduced_chi2": round(sum(lc_chi2) / len(lc_chi2), 4) if lc_chi2 else None,
            "rv_rms_kms": round(math.sqrt(sum(d * d for d in rv_diffs) / len(rv_diffs)), 4) if rv_diffs else None,
            "rv_reduced_chi2": round(sum(rv_chi2) / len(rv_chi2), 4) if rv_chi2 else None,
        }

    if _plot_data is not None:
        _plot_data["curves"] = curves
        _plot_data["obs_rows"] = obs_rows

    return {
        "phoebe_version": phoebe_version,
        "morphology": morphology,
        "passband": passband,
        "period_days": period_days,
        "mass_ratio_q": q,
        "sma_rsun": sma_rsun,
        "inclination_deg": incl_deg,
        "primary_eclipse_depth": pri_depth,
        "secondary_eclipse_depth": sec_depth,
        "k1_kms": k1_kms,
        "k2_kms": k2_kms,
        "n_phases": len(curves),
        "curves": curves,
        "observed_comparison": obs_comparison,
    }


def _figure(res, png_path, plot_data=None):
    """Plot PHOEBE normalized eclipsing binary light curve and primary/secondary RV curves."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else res
    curves = src.get("curves") or []
    obs_rows = src.get("obs_rows") or []

    fig, (ax0, ax1) = plt.subplots(2, 1, figsize=(8.8, 5.4), dpi=120, sharex=True)
    if curves:
        ph = np.array([c["phase"] for c in curves], dtype=float)
        fl = np.array([c["flux_norm"] for c in curves], dtype=float)
        r1 = np.array([c["rv1_kms"] for c in curves], dtype=float)
        r2 = np.array([c["rv2_kms"] for c in curves], dtype=float)
        ax0.plot(ph, fl, color="#1f4e78", lw=1.7, label=f"PHOEBE LC ({res['passband']})")
        ax1.plot(ph, r1, color="#dc2626", lw=1.6, label="Primary RV1")
        ax1.plot(ph, r2, color="#2563eb", lw=1.6, ls="--", label="Secondary RV2")

    obs_lc = [r for r in obs_rows if r.get("flux") is not None]
    if obs_lc:
        ax0.errorbar(
            [((r["phase"] + 0.5) % 1.0) - 0.5 for r in obs_lc],
            [r["flux"] for r in obs_lc],
            yerr=[r.get("err") or 0.0 for r in obs_lc],
            fmt="o",
            ms=4,
            color="#d95f02",
            label="Observed LC",
        )
    obs_rv1 = [r for r in obs_rows if r.get("rv1_kms") is not None]
    if obs_rv1:
        ax1.errorbar(
            [((r["phase"] + 0.5) % 1.0) - 0.5 for r in obs_rv1],
            [r["rv1_kms"] for r in obs_rv1],
            yerr=[r.get("err_kms") or 0.0 for r in obs_rv1],
            fmt="o",
            ms=4,
            color="#991b1b",
            label="Observed RV1",
        )

    ax0.set_ylabel("Normalized Flux")
    ax0.set_title(f"PHOEBE 2 ({res['morphology']}, P={res['period_days']:.2f} d, i={res['inclination_deg']:.1f} deg)")
    ax0.legend(frameon=False, fontsize=8)
    ax1.set_xlabel("Orbital Phase")
    ax1.set_ylabel("Radial Velocity (km/s)")
    ax1.legend(frameon=False, fontsize=8)
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def synthesize(ctx, inputs, options):
    ctx.progress(None, f"running PHOEBE 2 eclipsing binary model ({options['morphology']})")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("eclipsing binary synthesis", "phoebe", res["phoebe_version"], module="phoebe")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Morphology", res["morphology"], ""],
        ["Passband", res["passband"], ""],
        ["Orbital period", res["period_days"], "days"],
        ["Mass ratio q", res["mass_ratio_q"], ""],
        ["Primary eclipse depth", res["primary_eclipse_depth"], ""],
        ["Secondary eclipse depth", res["secondary_eclipse_depth"], ""],
        ["Primary semi-amplitude K1", res["k1_kms"], "km/s"],
        ["Secondary semi-amplitude K2", res["k2_kms"], "km/s"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "PHOEBE binary summary")

    cur_cols = [
        {"id": "phase", "label": "Phase"},
        {"id": "flux_norm", "label": "Normalized Flux"},
        {"id": "delta_mag", "label": "$\\Delta m$", "unit": "mag"},
        {"id": "rv1_kms", "label": "$\\mathrm{RV}_1$", "unit": "km/s"},
        {"id": "rv2_kms", "label": "$\\mathrm{RV}_2$", "unit": "km/s"},
    ]
    rel = ctx.write_json(
        "curves.json",
        _table(cur_cols, [[r[c["id"]] for c in cur_cols] for r in res["curves"]]),
    )
    ctx.artifact("table", rel, "PHOEBE synthetic light & RV curves")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting PHOEBE light curve & radial velocities")
        try:
            _figure(res, ctx.out_dir / "light_curve.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/light_curve.png", "PHOEBE light curve & RV")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "phoebe_version": res["phoebe_version"],
        "morphology": res["morphology"],
        "primary_eclipse_depth": res["primary_eclipse_depth"],
        "secondary_eclipse_depth": res["secondary_eclipse_depth"],
        "k1_kms": res["k1_kms"],
        "k2_kms": res["k2_kms"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with phoebe directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight PHOEBE lab run with phoebe directly.\n\n'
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
        "    print('primary_depth =', res['primary_eclipse_depth'], 'K1 =', res['k1_kms'])\n"
    )
