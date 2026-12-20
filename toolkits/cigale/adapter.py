"""CIGALE lab adapter: UV-to-Radio SED fitting via pcigale with git-lfs & template DB preflight.

`preflight_cigale` and `compute` are self-contained (stdlib, numpy, astropy, pcigale) so the
exported run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_cigale(require_ready=True, require_git_lfs=False):
    """Check git-lfs availability, pcigale import, and CIGALE stellar/dust template database."""
    import contextlib
    import importlib.metadata as meta
    import io
    import os
    from pathlib import Path
    import subprocess

    git_lfs_msg = (
        "pcigale needs git-lfs on this machine (macOS: brew install git-lfs, "
        "Debian/Ubuntu: sudo apt install git-lfs, conda: conda install -c conda-forge git-lfs); "
        "run `git lfs install` before installing the `cigale` environment. "
        "The first install also builds the CIGALE stellar/dust template database (~1 hour)."
    )
    db_missing_msg = (
        "CIGALE stellar/dust template database is missing or incomplete. "
        "Reinstall `pcigale` in the `cigale` environment with `git-lfs` active (`git lfs install`) "
        "so the template database builds during installation (or set CIGALE_DB_PATH)."
    )

    try:
        lfs_proc = subprocess.run(
            ["git", "lfs", "version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        git_lfs_ok = lfs_proc.returncode == 0
        git_lfs_version = (lfs_proc.stdout or lfs_proc.stderr or "").strip().splitlines()[0] if git_lfs_ok else None
    except OSError:
        git_lfs_ok = False
        git_lfs_version = None

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import pcigale
    except ImportError as exc:
        if not git_lfs_ok:
            msg = f"Missing upstream package 'pcigale'. {git_lfs_msg}"
        else:
            msg = (
                "Missing upstream package 'pcigale'. git-lfs is available; install the `cigale` "
                "managed environment (or run: pip install git+https://gitlab.lam.fr/cigale/cigale.git). "
                "The first install builds the CIGALE stellar/dust template database (~1 hour)."
            )
        if require_ready:
            raise ImportError(msg) from exc
        return {
            "ok": False,
            "git_lfs_available": git_lfs_ok,
            "git_lfs_version": git_lfs_version,
            "pcigale_installed": False,
            "pcigale_version": None,
            "template_db_ok": False,
            "template_db_path": None,
            "reason": msg,
        }

    try:
        pcigale_version = meta.version("pcigale")
    except Exception:
        pcigale_version = str(getattr(pcigale, "__version__", "installed"))

    if require_git_lfs and not git_lfs_ok:
        if require_ready:
            raise RuntimeError(git_lfs_msg)
        return {
            "ok": False,
            "git_lfs_available": False,
            "git_lfs_version": None,
            "pcigale_installed": True,
            "pcigale_version": pcigale_version,
            "template_db_ok": False,
            "template_db_path": None,
            "reason": git_lfs_msg,
        }

    # Inspect template database when pcigale has a physical directory or CIGALE_DB_PATH is set.
    template_db_ok = True
    template_db_path = None
    db_reason = None
    env_db = os.environ.get("CIGALE_DB_PATH", "").strip()
    if env_db:
        db_p = Path(env_db)
        if not db_p.is_file() or db_p.stat().st_size <= 0:
            template_db_ok = False
            db_reason = f"CIGALE_DB_PATH ({db_p.name!r}) does not exist or is empty. {db_missing_msg}"
        else:
            with db_p.open("rb") as fh:
                head = fh.read(64)
            if head.startswith(b"version https://git-lfs.github.com/spec/v1"):
                template_db_ok = False
                db_reason = f"CIGALE_DB_PATH ({db_p.name!r}) is an unfetched git-lfs pointer. {git_lfs_msg}"
            else:
                template_db_path = db_p.name
    else:
        pc_file = getattr(pcigale, "__file__", None)
        if pc_file:
            pkg_dir = Path(pc_file).resolve().parent
            db_candidates = [
                pkg_dir / "database" / "database.sqlite",
                pkg_dir / "data" / "database.sqlite",
                pkg_dir / "database.sqlite",
            ]
            found_db = next((c for c in db_candidates if c.is_file()), None)
            if found_db is not None:
                if found_db.stat().st_size <= 0:
                    template_db_ok = False
                    db_reason = db_missing_msg
                else:
                    with found_db.open("rb") as fh:
                        head = fh.read(64)
                    if head.startswith(b"version https://git-lfs.github.com/spec/v1"):
                        template_db_ok = False
                        db_reason = f"CIGALE database file is an unfetched git-lfs pointer. {git_lfs_msg}"
                    else:
                        template_db_path = str(found_db.relative_to(pkg_dir))
            else:
                # Inspect pcigale/data and pcigale/database (CIGALE >= v2022 uses SimpleDatabase .pickle files).
                data_dir = pkg_dir / "data"
                db_dir = pkg_dir / "database"
                scan_dirs = [d for d in (data_dir, db_dir) if d.is_dir()]
                if not scan_dirs:
                    template_db_ok = False
                    db_reason = db_missing_msg
                else:
                    lfs_ptr = False
                    found_pickle = None
                    for sdir in scan_dirs:
                        for cand in sorted(sdir.rglob("*")):
                            if not cand.is_file():
                                continue
                            try:
                                st_size = cand.stat().st_size
                            except OSError:
                                continue
                            if st_size < 512:
                                try:
                                    if cand.read_bytes().startswith(b"version https://git-lfs.github.com/spec/v1"):
                                        lfs_ptr = True
                                        break
                                except OSError:
                                    pass
                            if st_size > 0 and cand.suffix.lower() == ".pickle":
                                if cand.name == "parameters.pickle" or found_pickle is None:
                                    found_pickle = cand
                        if lfs_ptr:
                            break
                    if lfs_ptr:
                        template_db_ok = False
                        db_reason = f"CIGALE data files are unfetched git-lfs pointers. {git_lfs_msg}"
                    elif found_pickle is not None:
                        template_db_ok = True
                        template_db_path = str(found_pickle.relative_to(pkg_dir))
                    else:
                        template_db_ok = False
                        db_reason = db_missing_msg

    if not template_db_ok:
        if require_ready:
            raise RuntimeError(db_reason or db_missing_msg)
        return {
            "ok": False,
            "git_lfs_available": git_lfs_ok,
            "git_lfs_version": git_lfs_version,
            "pcigale_installed": True,
            "pcigale_version": pcigale_version,
            "template_db_ok": False,
            "template_db_path": None,
            "reason": db_reason or db_missing_msg,
        }

    return {
        "ok": True,
        "git_lfs_available": git_lfs_ok,
        "git_lfs_version": git_lfs_version,
        "pcigale_installed": True,
        "pcigale_version": pcigale_version,
        "template_db_ok": True,
        "template_db_path": template_db_path,
        "reason": None,
    }


def compute(inputs, opt, log=print, _plot_data=None):
    """Run pcigale check and pcigale run on photometry/INI inputs or generated config."""
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import subprocess
    import sys
    import tempfile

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

    method_opt = str(opt.get("analysis_method", "auto")).strip().lower()
    if method_opt not in ("auto", "pdf_analysis", "savefluxes"):
        raise ValueError(f"Unsupported analysis_method {method_opt!r}")
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    redshift = float(opt.get("redshift", 0.15))
    tau_main_myr = float(opt.get("tau_main_myr", 2000.0))
    age_main_myr = float(opt.get("age_main_myr", 4500.0))
    f_burst = float(opt.get("f_burst", 0.05))
    metallicity = str(opt.get("metallicity", "0.02")).strip()
    ebv_lines = float(opt.get("ebv_lines", 0.25))
    qpah = str(opt.get("qpah", "2.50")).strip()
    umin = float(opt.get("umin", 5.0))
    frac_agn = float(opt.get("frac_agn", 0.05))
    bands_str = str(opt.get("bands", "galex.FUV, galex.NUV, sdss.up, sdss.gp, sdss.rp, sdss.ip, sdss.zp, 2mass.J, 2mass.H, 2mass.Ks")).strip()

    for pname, val in (
        ("redshift", redshift),
        ("tau_main_myr", tau_main_myr),
        ("age_main_myr", age_main_myr),
        ("f_burst", f_burst),
        ("ebv_lines", ebv_lines),
        ("umin", umin),
        ("frac_agn", frac_agn),
    ):
        if not math.isfinite(val):
            raise ValueError(f"CIGALE parameter {pname!r} must be finite")

    if not (0.0 <= redshift <= 15.0):
        raise ValueError("redshift must be in [0.0, 15.0]")
    if not (10.0 <= tau_main_myr <= 20000.0):
        raise ValueError("tau_main_myr must be in [10.0, 20000.0]")
    if not (10.0 <= age_main_myr <= 13700.0):
        raise ValueError("age_main_myr must be in [10.0, 13700.0]")
    if not (0.0 <= f_burst <= 0.9):
        raise ValueError("f_burst must be in [0.0, 0.9]")
    if metallicity not in ("0.0001", "0.0004", "0.004", "0.008", "0.02", "0.05"):
        raise ValueError(f"Unsupported metallicity {metallicity!r}")
    if not (0.0 <= ebv_lines <= 3.0):
        raise ValueError("ebv_lines must be in [0.0, 3.0]")
    if qpah not in ("0.47", "1.12", "1.77", "2.50", "3.19", "3.90", "4.58", "5.26", "5.95", "6.63", "7.32"):
        raise ValueError(f"Unsupported qpah {qpah!r}")
    if not (0.1 <= umin <= 50.0):
        raise ValueError("umin must be in [0.1, 50.0]")
    if not (0.0 <= frac_agn <= 0.99):
        raise ValueError("frac_agn must be in [0.0, 0.99]")
    if not bands_str or any(ord(c) < 32 or ord(c) == 127 for c in bands_str):
        raise ValueError("bands must be a non-empty single-line comma-separated filter list")

    pre = preflight_cigale(require_ready=True, require_git_lfs=False)

    def _parse_observations(raw_text):
        lines = raw_text.splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows_out = []

        def _norm_col(name):
            return re.sub(r"[^a-z0-9_.+-]+", "", name.strip().lower())

        for line_no, raw_ln in enumerate(lines, start=1):
            s = raw_ln.strip()
            if not s:
                continue
            if s.startswith("#"):
                # Allow CIGALE `# id redshift band band_err` header comment if header not yet seen
                if header is None and ("redshift" in s.lower() or "f_nu" in s.lower() or "band" in s.lower()):
                    s = s.lstrip("#").strip()
                else:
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
                header = [p.strip() for p in parts]
                continue
            row = {}
            for idx, col in enumerate(header):
                if idx < len(parts):
                    row[col] = parts[idx]
            rows_out.append(row)

        if not header or not rows_out:
            raise ValueError("Observed photometry table must contain a header and at least one data row")

        norm_keys = {_norm_col(k): k for k in header}
        band_col = next((norm_keys[k] for k in ("band", "filter", "filter_name", "name") if k in norm_keys), None)
        flux_col = next((norm_keys[k] for k in ("f_nu_mjy", "flux_mjy", "fnu_mjy", "flux", "f_nu") if k in norm_keys), None)
        err_col = next((norm_keys[k] for k in ("f_nu_err_mjy", "flux_err_mjy", "fnu_err_mjy", "flux_err", "err", "sigma") if k in norm_keys), None)

        if band_col and flux_col:
            band_vals = []
            seen = set()
            for row in rows_out:
                b = str(row.get(band_col, "")).strip().replace(" ", "_")
                if not b or b in seen:
                    continue
                f = fin(row.get(flux_col))
                if f is None or f <= 0.0:
                    raise ValueError(f"Observation band {b!r} flux must be finite and positive")
                ev = fin(row.get(err_col)) if err_col else None
                err_val = ev if (ev is not None and ev > 0.0) else abs(f) * 0.1
                seen.add(b)
                band_vals.append((b, f, err_val))
            if not band_vals:
                raise ValueError("Observation table contains zero valid photometry bands")
            hdr_cols = ["id", "redshift"]
            val_cols = ["obj0", f"{redshift:.6f}"]
            for b, f, err_val in band_vals:
                hdr_cols.extend([b, f"{b}_err"])
                val_cols.extend([f"{f:.6g}", f"{err_val:.6g}"])
            obs_text = "# " + " ".join(hdr_cols) + "\n" + " ".join(val_cols) + "\n"
            return obs_text, [b for b, _, _ in band_vals], len(band_vals)

        # Wide CIGALE format
        numeric_cols = []
        for col in header:
            if col.lower() in ("id", "redshift", "z"):
                continue
            if fin(rows_out[0].get(col)) is not None:
                numeric_cols.append(col)
        if not numeric_cols:
            raise ValueError(f"Observation table header {header} lacks recognizable band/flux columns")
        hdr_cols = ["id", "redshift"] + numeric_cols
        out_lines = ["# " + " ".join(hdr_cols)]
        for idx, row in enumerate(rows_out[:250]):
            obj_id = str(row.get("id", f"obj{idx}")).strip().replace(" ", "_") or f"obj{idx}"
            z_raw = fin(row.get("redshift", row.get("z")))
            z_val = z_raw if (z_raw is not None and z_raw >= 0.0) else redshift
            vals = [obj_id, f"{z_val:.6f}"]
            for col in numeric_cols:
                v = fin(row.get(col))
                vals.append(f"{v:.6g}" if v is not None else "-99")
            out_lines.append(" ".join(vals))
        obs_bands = [c for c in numeric_cols if not c.endswith("_err")]
        return "\n".join(out_lines) + "\n", obs_bands, len(rows_out)

    obs_raw = inputs_map.get("observations")
    ini_raw = inputs_map.get("pcigale_ini")
    has_obs = False
    obs_text = ""
    obs_bands = []
    obs_count = 0
    obs_source = None

    if obs_raw is not None and str(obs_raw).strip():
        obs_name, obs_bytes = _read_confined_bytes(
            obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 32_000_000, "Observed photometry table"
        )
        obs_text, obs_bands, obs_count = _parse_observations(obs_bytes.decode("utf-8"))
        has_obs = True
        obs_source = f"uploaded:{obs_name}"

    if method_opt == "pdf_analysis" and not has_obs:
        raise ValueError(
            "analysis_method='pdf_analysis' requires an uploaded observations photometry table "
            "(or set analysis_method='auto' / 'savefluxes' for forward SED synthesis)."
        )

    effective_method = "pdf_analysis" if (method_opt == "pdf_analysis" or (method_opt == "auto" and has_obs)) else "savefluxes"

    if ini_raw is not None and str(ini_raw).strip():
        ini_name, ini_bytes = _read_confined_bytes(
            ini_raw, {".ini", ".txt", ".cfg"}, 4_000_000, "pcigale.ini config"
        )
        base_ini = ini_bytes.decode("utf-8")
        if not base_ini.strip():
            raise ValueError(f"Uploaded pcigale.ini {ini_name!r} is empty")
        ini_source = f"uploaded:{ini_name}"
    else:
        base_ini = "\n".join([
            "data_file = observations.txt",
            "parameters_file =",
            "sed_modules = sfhdelayed, bc03, dustatt_modified_starburst, dl2014, skirtor2016, redshifting",
            f"analysis_method = {effective_method}",
            "cores = 1",
            f"bands = {bands_str}",
            "[sed_modules_params]",
            "  [[sfhdelayed]]",
            f"    tau_main = {tau_main_myr:.1f}",
            f"    age_main = {age_main_myr:.1f}",
            "    tau_burst = 50.0",
            "    age_burst = 20.0",
            f"    f_burst = {f_burst:.4f}",
            "    sfr_A = 1.0",
            "    normalise = True",
            "  [[bc03]]",
            "    imf = 1",
            f"    metallicity = {metallicity}",
            "    separation_age = 10",
            "  [[dustatt_modified_starburst]]",
            f"    E_BV_lines = {ebv_lines:.4f}",
            "    E_BV_factor = 0.44",
            "    uv_bump_wavelength = 217.5",
            "    uv_bump_width = 35.0",
            "    uv_bump_amplitude = 0.0",
            "    powerlaw_slope = 0.0",
            "    Ext_law_emission_lines = 1",
            "    Rv = 3.1",
            "  [[dl2014]]",
            f"    qpah = {qpah}",
            f"    umin = {umin:.3f}",
            "    alpha = 2.0",
            "    gamma = 0.02",
            "  [[skirtor2016]]",
            "    t = 7",
            "    pl = 1.0",
            "    q = 1.0",
            "    oa = 40",
            "    R = 20",
            "    Mcl = 0.97",
            "    i = 30",
            "    disk_type = 1",
            "    delta = -0.36",
            f"    fracAGN = {frac_agn:.4f}",
            "    fracAGN_bol = False",
            "    law = 0",
            "    EBV = 0.03",
            "    temperature = 100.0",
            "    emissivity = 1.6",
            "  [[redshifting]]",
            f"    redshift = {redshift:.6f}",
            "",
        ])
        ini_source = "generated"

    out_lines = []
    has_analysis_params = False
    configured_bands = set()
    reported_redshift = redshift
    for line in base_ini.splitlines():
        stripped = line.strip()
        key = stripped.split("=", 1)[0].strip().lower() if "=" in stripped else ""
        if key == "data_file":
            out_lines.append("data_file = observations.txt" if effective_method == "pdf_analysis" else "data_file =")
        elif key == "parameters_file":
            out_lines.append("parameters_file =")
        elif key == "analysis_method":
            out_lines.append(f"analysis_method = {effective_method}")
        elif key == "cores":
            out_lines.append("cores = 1")
        elif key == "bands":
            if effective_method == "pdf_analysis" and obs_bands:
                bands_val = ", ".join(obs_bands)
                out_lines.append("bands = " + bands_val)
            else:
                bands_val = stripped.split("=", 1)[1].strip() if "=" in stripped else ""
                out_lines.append(line)
            for btok in bands_val.split(","):
                bclean = btok.strip()
                if bclean:
                    configured_bands.add(bclean)
        elif key == "redshift" and ini_source.startswith("uploaded:"):
            raw_z = stripped.split("=", 1)[1].strip() if "=" in stripped else ""
            fz = fin(raw_z)
            if fz is not None and fz >= 0.0:
                reported_redshift = fz
            out_lines.append(line)
        else:
            if stripped == "[analysis_params]":
                has_analysis_params = True
            out_lines.append(line)

    if not has_analysis_params:
        out_lines.append("")
        out_lines.append("[analysis_params]")
        out_lines.append("  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN")
        if effective_method == "savefluxes":
            out_lines.append("  save_sed = True")
            out_lines.append("  blocks = 1")
        else:
            out_lines.append("  save_best_sed = True")
            out_lines.append("  lim_flag = noscaling")
            out_lines.append("  mock_flag = False")
            out_lines.append("  redshift_decimals = 2")
            out_lines.append("  blocks = 1")
    patched_ini = "\n".join(out_lines) + "\n"

    metric_prefixes = (
        "best.", "bayes.", "sfh.", "stellar.", "dust.",
        "agn.", "attenuation.", "nebular.", "radio.", "universe.", "xray.",
    )

    log(f"Running pcigale {pre['pcigale_version']} (method={effective_method}, git_lfs={pre['git_lfs_available']})")
    metrics = {}
    sed_points = []
    photometry = []

    with tempfile.TemporaryDirectory(prefix="cgs-cigale-lab-") as tmpdir:
        tmp = Path(tmpdir)
        if effective_method == "pdf_analysis" and has_obs:
            (tmp / "observations.txt").write_text(obs_text, encoding="utf-8")
        (tmp / "pcigale.ini").write_text(patched_ini, encoding="utf-8")

        check_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "check"],
            cwd=tmpdir,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        if check_proc.returncode != 0:
            detail = (check_proc.stderr or check_proc.stdout or "").strip()[:500]
            hint = ""
            if any(tok in detail.lower() for tok in ("database", "sqlite", "lfs", "bc03", "dl2014", "table")):
                hint = (
                    " (Ensure git-lfs is installed (`git lfs install`) and the CIGALE stellar/dust "
                    "template database has been built.)"
                )
            raise RuntimeError(f"pcigale check failed (exit {check_proc.returncode}): {detail}{hint}")

        run_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "run"],
            cwd=tmpdir,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        if run_proc.returncode != 0:
            detail = (run_proc.stderr or run_proc.stdout or "").strip()[:500]
            hint = ""
            if any(tok in detail.lower() for tok in ("database", "sqlite", "lfs", "bc03", "dl2014", "table")):
                hint = (
                    " (Ensure git-lfs is installed (`git lfs install`) and the CIGALE stellar/dust "
                    "template database has been built.)"
                )
            raise RuntimeError(f"pcigale run failed (exit {run_proc.returncode}): {detail}{hint}")

        out_dir = tmp / "out"
        if out_dir.is_dir():
            results_fits = out_dir / "results.fits"
            block_files = sorted(out_dir.glob("models-block-*.fits"))
            table_fits = results_fits if results_fits.is_file() else (block_files[0] if block_files else None)
            if table_fits is not None:
                from astropy.table import Table
                tbl = Table.read(str(table_fits))
                if len(tbl) > 0:
                    row = tbl[0]
                    for col in tbl.colnames:
                        val = row[col]
                        if hasattr(val, "item"):
                            val = val.item()
                        fv = fin(val)
                        if fv is None:
                            continue
                        if col.startswith(metric_prefixes):
                            metrics[col] = round(fv, 6)
                        elif col in configured_bands or (
                            not configured_bands and "." in col and not col.endswith("_err")
                        ):
                            photometry.append({"band": col, "f_nu_mjy": round(fv, 6)})

            sed_files = sorted(f for f in out_dir.iterdir() if f.name.endswith("_best_model.fits"))
            if not sed_files:
                sed_files = sorted(f for f in out_dir.iterdir() if f.name.endswith("_model.fits"))
            if sed_files:
                from astropy.table import Table
                sed_tbl = Table.read(str(sed_files[0]))
                if "wavelength" in sed_tbl.colnames and "Fnu" in sed_tbl.colnames:
                    step = max(1, len(sed_tbl) // 300)
                    for idx in range(0, len(sed_tbl), step):
                        lam_nm = fin(sed_tbl["wavelength"][idx])
                        fnu_mjy = fin(sed_tbl["Fnu"][idx])
                        if lam_nm is None or lam_nm <= 0.0 or fnu_mjy is None:
                            continue
                        pt = {
                            "lambda_obs_um": round(lam_nm * 1e-3, 6),
                            "f_nu_mjy": round(fnu_mjy, 6),
                        }
                        if "L_lambda_total" in sed_tbl.colnames:
                            l_lam = fin(sed_tbl["L_lambda_total"][idx])
                            if l_lam is not None and l_lam > 0.0:
                                pt["nu_l_nu_total_lsun"] = round((lam_nm * l_lam) / 3.828e26, 6)
                        sed_points.append(pt)

    if _plot_data is not None:
        _plot_data["sed"] = sed_points
        _plot_data["photometry"] = photometry

    return {
        "toolkit": "cigale",
        "pcigale_version": pre["pcigale_version"],
        "git_lfs_available": pre["git_lfs_available"],
        "git_lfs_version": pre["git_lfs_version"],
        "template_db_ok": pre["template_db_ok"],
        "template_db_path": pre["template_db_path"],
        "analysis_method": effective_method,
        "redshift": round(reported_redshift, 5),
        "ini_source": ini_source,
        "observations_source": obs_source,
        "observation_count": obs_count,
        "sed_point_count": len(sed_points),
        "photometry_band_count": len(photometry),
        "metrics": metrics,
        "photometry": photometry,
        "sed": sed_points,
    }


def _figure(res, png_path, plot_data=None):
    import math
    import numpy as np

    sed = res.get("sed") or []
    phot = res.get("photometry") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, ax = plt.subplots(figsize=(5.8, 3.8), dpi=160)
        if sed:
            xs = [p["lambda_obs_um"] for p in sed if p["f_nu_mjy"] > 0]
            ys = [p["f_nu_mjy"] for p in sed if p["f_nu_mjy"] > 0]
            if xs:
                ax.loglog(xs, ys, "-", color="#1f4e78", lw=1.5, label="CIGALE SED")
        elif phot:
            xs = list(range(len(phot)))
            ys = [max(p["f_nu_mjy"], 1e-9) for p in phot]
            ax.semilogy(xs, ys, "o", color="#d95f02", ms=5, label="Model photometry")
            ax.set_xticks(xs)
            ax.set_xticklabels([p["band"] for p in phot], rotation=35, ha="right", fontsize=7)
        ax.set_xlabel(r"Observed wavelength ($\mu$m)" if sed else "Band")
        ax.set_ylabel(r"$F_\nu$ (mJy)")
        ax.set_title(f"CIGALE {res['analysis_method']} (z={res['redshift']:.2f})")
        if sed or phot:
            ax.legend(frameon=False, fontsize=8)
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


def run_cigale(ctx, inputs, options):
    ctx.progress(None, f"running pcigale ({options['analysis_method']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("energy-balance SED fitting", "pcigale", res["pcigale_version"], module="pcigale")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Analysis method", res["analysis_method"], ""],
        ["Redshift z", res["redshift"], ""],
        ["git-lfs available", res["git_lfs_available"], ""],
        ["Template DB ready", res["template_db_ok"], ""],
        ["Observations", res["observation_count"], "rows/bands"],
        ["Photometry bands", res["photometry_band_count"], ""],
        ["SED samples", res["sed_point_count"], ""],
    ]
    for mk, mv in sorted(res["metrics"].items())[:20]:
        sum_rows.append([mk, mv, ""])

    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "CIGALE SED summary")

    ph_cols = [
        {"id": "band", "label": "Filter band"},
        {"id": "f_nu_mjy", "label": "F_nu", "unit": "mJy"},
    ]
    rel = ctx.write_json(
        "photometry.json",
        _table(ph_cols, [[r[c["id"]] for c in ph_cols] for r in res["photometry"]]),
    )
    ctx.artifact("table", rel, "CIGALE photometry")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.85, "plotting CIGALE SED")
        try:
            _figure(res, ctx.out_dir / "sed.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/sed.png", "CIGALE best-model SED")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "pcigale_version": res["pcigale_version"],
        "analysis_method": res["analysis_method"],
        "git_lfs_available": res["git_lfs_available"],
        "template_db_ok": res["template_db_ok"],
        "photometry_band_count": res["photometry_band_count"],
        "sed_point_count": res["sed_point_count"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with pcigale directly."""
    src = inspect.getsource(preflight_cigale) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight CIGALE lab run directly.\n\n'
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
        "    print('method =', res['analysis_method'], 'sed_points =', res['sed_point_count'])\n"
    )
