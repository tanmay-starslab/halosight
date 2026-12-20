"""EAZY / SExtractor (SEP) lab adapter: photometric redshifts and 2D source extraction.

`compute` is the whole science path and imports only stdlib, numpy, scipy, astropy, eazy, and sep.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run EAZY photometric redshift p(z) and/or SEP 2D source extraction & Kron photometry."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import warnings
    import numpy as np

    workflow = str(opt.get("workflow", "both")).strip().lower()
    if workflow not in ("both", "photoz", "extract"):
        raise ValueError(f"Unsupported workflow {workflow!r}; expected 'both', 'photoz', or 'extract'")

    preset = str(opt.get("preset", "jwst_highz_dropout")).strip().lower()
    valid_presets = (
        "jwst_highz_dropout",
        "cosmos_lbg_z3",
        "quiescent_balmer_z1_8",
        "dusty_starburst_z2_4",
        "local_starforming_z0_4",
    )
    if preset not in valid_presets:
        raise ValueError(f"Unsupported preset {preset!r}; expected one of {valid_presets}")

    igm_model = str(opt.get("igm_model", "inoue14")).strip().lower()
    if igm_model not in ("inoue14", "asada24", "none"):
        raise ValueError(f"Unsupported igm_model {igm_model!r}; expected 'inoue14', 'asada24', or 'none'")

    z_min = float(opt.get("z_min", 0.0))
    z_max = float(opt.get("z_max", 15.0))
    z_step = float(opt.get("z_step", 0.05))
    sys_err = float(opt.get("sys_err", 0.03))
    odds_dz = float(opt.get("odds_dz", 0.2))
    detect_thresh = float(opt.get("detect_thresh_sigma", 2.5))
    detect_minarea = int(opt.get("detect_minarea_px", 5))
    aperture_r = float(opt.get("aperture_radius_px", 4.0))
    mag_zp = float(opt.get("mag_zeropoint", 25.0))
    image_size = int(opt.get("image_size_px", 96))
    n_synth_src = int(opt.get("n_synthetic_sources", 6))
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    seed = int(opt.get("seed", 42))

    for pname, val in (
        ("z_min", z_min),
        ("z_max", z_max),
        ("z_step", z_step),
        ("sys_err", sys_err),
        ("odds_dz", odds_dz),
        ("detect_thresh_sigma", detect_thresh),
        ("aperture_radius_px", aperture_r),
        ("mag_zeropoint", mag_zp),
    ):
        if not math.isfinite(val):
            raise ValueError(f"EAZY/SEP parameter {pname!r} must be finite")

    if z_min < 0.0 or z_min > 14.5:
        raise ValueError(f"z_min ({z_min}) must be within [0.0, 14.5]")
    if z_max <= z_min or z_max > 18.0:
        raise ValueError(f"z_max ({z_max}) must be strictly greater than z_min ({z_min}) and <= 18.0")
    if z_step < 0.01 or z_step > 0.25:
        raise ValueError(f"z_step ({z_step}) must be within [0.01, 0.25]")
    if sys_err < 0.0 or sys_err > 0.25:
        raise ValueError(f"sys_err ({sys_err}) must be within [0.0, 0.25]")
    if odds_dz < 0.02 or odds_dz > 1.0:
        raise ValueError(f"odds_dz ({odds_dz}) must be within [0.02, 1.0]")
    if detect_thresh < 1.0 or detect_thresh > 20.0:
        raise ValueError(f"detect_thresh_sigma ({detect_thresh}) must be within [1.0, 20.0]")
    if detect_minarea < 3 or detect_minarea > 100:
        raise ValueError(f"detect_minarea_px ({detect_minarea}) must be within [3, 100]")
    if aperture_r < 1.5 or aperture_r > 25.0:
        raise ValueError(f"aperture_radius_px ({aperture_r}) must be within [1.5, 25.0]")
    if mag_zp < 15.0 or mag_zp > 35.0:
        raise ValueError(f"mag_zeropoint ({mag_zp}) must be within [15.0, 35.0]")
    if image_size < 32 or image_size > 256:
        raise ValueError(f"image_size_px ({image_size}) must be within [32, 256]")
    if n_synth_src < 1 or n_synth_src > 32:
        raise ValueError(f"n_synthetic_sources ({n_synth_src}) must be within [1, 32]")
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")
    if seed < 0 or seed > 2_147_483_647:
        raise ValueError(f"seed ({seed}) must be within [0, 2147483647]")

    quiet = io.StringIO()
    eazy_pkg = None
    eazy_igm = None
    eazy_templates = None
    eazy_filters = None
    eazy_version = None
    sep_mod = None
    sep_version = None
    nnls_fn = None

    if workflow in ("both", "photoz"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), warnings.catch_warnings():
                warnings.simplefilter("ignore")
                import eazy as eazy_pkg
                from eazy import filters as eazy_filters
                from eazy import igm as eazy_igm
                from eazy import templates as eazy_templates
                from scipy.optimize import nnls as nnls_fn
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'eazy' (or 'scipy'). Install the 'sed' managed environment "
                "(or run: pip install eazy scipy)."
            ) from exc
        try:
            eazy_version = meta.version("eazy")
        except Exception:
            eazy_version = str(getattr(eazy_pkg, "__version__", "installed"))

    if workflow in ("both", "extract"):
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import sep as sep_mod
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'sep'. Install the 'sed' managed environment "
                "(or run: pip install sep)."
            ) from exc
        try:
            sep_version = meta.version("sep")
        except Exception:
            sep_version = str(getattr(sep_mod, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"photometry": str(inputs)}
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

        suffix = resolved.suffix.lower()
        if suffix not in allowed_exts:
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
        return resolved.name, suffix, raw_bytes

    def _decode_utf8(raw_bytes, label):
        try:
            return raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"{label} must be UTF-8 encoded text: {exc}") from exc

    def _parse_photometry(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        bands = []
        for line_no, raw_line in enumerate(raw_text.splitlines(), start=1):
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if delim_opt == "auto" and "," in line and len(line.split(",")) >= 3:
                parts = [c.strip() for c in line.split(",")]
            else:
                parts = [c.strip() for c in line.split(sep)] if sep is not None else line.split()
            parts = [p for p in parts if p != ""]
            if len(parts) < 3:
                continue
            if not bands and header is None:
                try:
                    float(parts[1])
                    is_hdr = False
                except ValueError:
                    is_hdr = True
                if is_hdr:
                    header = [c.lower().replace("-", "_") for c in parts]
                    continue
            if header is not None:
                if len(parts) != len(header):
                    raise ValueError(f"Photometry row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                bk = next((k for k in ("band", "filter", "name") if k in rmap), None)
                wk = next((k for k in ("lambda_um", "wave_um", "wavelength_um", "lambda_eff") if k in rmap), None)
                fk = next((k for k in ("flux_ujy", "flux", "fnu") if k in rmap), None)
                ek = next((k for k in ("flux_err_ujy", "err_ujy", "flux_err", "err") if k in rmap), None)
                if wk is None or fk is None:
                    raise ValueError("Photometry header must include lambda_um (or wave_um) and flux_ujy columns")
                bname = rmap[bk] if bk is not None else f"B{len(bands) + 1}"
                try:
                    lam_um = float(rmap[wk])
                    f_val = float(rmap[fk])
                    e_val = float(rmap[ek]) if ek is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric photometry on row {line_no}: {line!r}") from exc
            else:
                try:
                    bname = parts[0]
                    lam_um = float(parts[1])
                    f_val = float(parts[2])
                    e_val = float(parts[3]) if len(parts) >= 4 else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric photometry on row {line_no}: {line!r}") from exc
            if not (math.isfinite(lam_um) and lam_um > 0.05 and lam_um < 100.0):
                raise ValueError(f"Row {line_no} wavelength lambda_um={lam_um} must be in (0.05, 100) um")
            if not math.isfinite(f_val):
                raise ValueError(f"Row {line_no} contains non-finite flux")
            if e_val is not None and (not math.isfinite(e_val) or e_val <= 0.0):
                raise ValueError(f"Row {line_no} contains invalid flux_err")
            bands.append({"band": str(bname), "lambda_um": lam_um, "flux_ujy": f_val, "flux_err_ujy": e_val})
        if len(bands) < 3:
            raise ValueError(f"Photometry table must have at least 3 bands (got {len(bands)})")
        if any(b["flux_err_ujy"] is None for b in bands):
            abs_fluxes = [abs(b["flux_ujy"]) for b in bands if abs(b["flux_ujy"]) > 0.0]
            ref_flux = float(np.median(abs_fluxes)) if abs_fluxes else 1.0
            floor = max(0.02 * ref_flux, 1.0e-30)
            for b in bands:
                if b["flux_err_ujy"] is None:
                    b["flux_err_ujy"] = max(abs(b["flux_ujy"]) * 0.08, floor)
        bands.sort(key=lambda b: b["lambda_um"])
        return bands

    def _parse_image_2d(suffix, raw_bytes):
        if suffix == ".fits":
            try:
                from astropy.io import fits
            except ImportError as exc:
                raise ImportError("Reading FITS images requires astropy (included in 'sed' env)") from exc
            with fits.open(io.BytesIO(raw_bytes)) as hdul:
                arr = None
                for hdu in hdul:
                    if hdu.data is not None and np.ndim(hdu.data) >= 2:
                        raw_arr = np.asarray(hdu.data, dtype=np.float64)
                        while raw_arr.ndim > 2:
                            raw_arr = raw_arr[0]
                        arr = raw_arr
                        break
                if arr is None:
                    raise ValueError("Uploaded FITS file contains no 2D image HDU")
        else:
            sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
            sep = sep_map[delim_opt]
            rows = []
            for raw_line in _decode_utf8(raw_bytes, "2D image").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if delim_opt == "auto" and "," in line:
                    parts = [c.strip() for c in line.split(",") if c.strip()]
                else:
                    parts = [c.strip() for c in line.split(sep)] if sep is not None else line.split()
                if parts:
                    rows.append([float(v) for v in parts])
            if not rows or any(len(r) != len(rows[0]) for r in rows):
                raise ValueError("Uploaded ASCII 2D image must be a rectangular numeric matrix")
            arr = np.asarray(rows, dtype=np.float64)
        if arr.shape[0] < 16 or arr.shape[1] < 16:
            raise ValueError(f"Uploaded 2D image shape {arr.shape} must be at least 16x16")
        finite_mask = np.isfinite(arr)
        if not np.any(finite_mask):
            raise ValueError("Uploaded 2D image contains no finite pixels")
        if not np.all(finite_mask):
            img_mask = np.ascontiguousarray(~finite_mask, dtype=bool)
            arr = np.where(finite_mask, arr, 0.0)
        else:
            img_mask = None
        return np.ascontiguousarray(arr, dtype=np.float64), img_mask

    preset_catalogs = {
        "jwst_highz_dropout": [
            {"band": "F090W", "lambda_um": 0.902, "flux_ujy": 0.002, "flux_err_ujy": 0.015},
            {"band": "F115W", "lambda_um": 1.154, "flux_ujy": 0.008, "flux_err_ujy": 0.015},
            {"band": "F150W", "lambda_um": 1.501, "flux_ujy": 0.195, "flux_err_ujy": 0.016},
            {"band": "F200W", "lambda_um": 1.989, "flux_ujy": 0.235, "flux_err_ujy": 0.018},
            {"band": "F277W", "lambda_um": 2.762, "flux_ujy": 0.210, "flux_err_ujy": 0.019},
            {"band": "F356W", "lambda_um": 3.568, "flux_ujy": 0.185, "flux_err_ujy": 0.018},
            {"band": "F410M", "lambda_um": 4.082, "flux_ujy": 0.175, "flux_err_ujy": 0.020},
            {"band": "F444W", "lambda_um": 4.404, "flux_ujy": 0.165, "flux_err_ujy": 0.020},
        ],
        "cosmos_lbg_z3": [
            {"band": "u", "lambda_um": 0.375, "flux_ujy": 0.04, "flux_err_ujy": 0.04},
            {"band": "g", "lambda_um": 0.487, "flux_ujy": 0.52, "flux_err_ujy": 0.05},
            {"band": "r", "lambda_um": 0.625, "flux_ujy": 0.92, "flux_err_ujy": 0.06},
            {"band": "i", "lambda_um": 0.768, "flux_ujy": 0.88, "flux_err_ujy": 0.06},
            {"band": "z", "lambda_um": 0.903, "flux_ujy": 0.84, "flux_err_ujy": 0.07},
            {"band": "J", "lambda_um": 1.253, "flux_ujy": 0.95, "flux_err_ujy": 0.09},
            {"band": "H", "lambda_um": 1.645, "flux_ujy": 1.15, "flux_err_ujy": 0.11},
            {"band": "Ks", "lambda_um": 2.159, "flux_ujy": 1.22, "flux_err_ujy": 0.12},
        ],
        "quiescent_balmer_z1_8": [
            {"band": "B", "lambda_um": 0.445, "flux_ujy": 0.06, "flux_err_ujy": 0.04},
            {"band": "V", "lambda_um": 0.548, "flux_ujy": 0.12, "flux_err_ujy": 0.04},
            {"band": "i", "lambda_um": 0.768, "flux_ujy": 0.42, "flux_err_ujy": 0.05},
            {"band": "z", "lambda_um": 0.903, "flux_ujy": 1.10, "flux_err_ujy": 0.08},
            {"band": "J", "lambda_um": 1.253, "flux_ujy": 4.85, "flux_err_ujy": 0.25},
            {"band": "H", "lambda_um": 1.645, "flux_ujy": 7.60, "flux_err_ujy": 0.35},
            {"band": "Ks", "lambda_um": 2.159, "flux_ujy": 10.2, "flux_err_ujy": 0.45},
            {"band": "CH1", "lambda_um": 3.550, "flux_ujy": 11.4, "flux_err_ujy": 0.60},
        ],
        "dusty_starburst_z2_4": [
            {"band": "B", "lambda_um": 0.445, "flux_ujy": 0.08, "flux_err_ujy": 0.04},
            {"band": "R", "lambda_um": 0.658, "flux_ujy": 0.24, "flux_err_ujy": 0.04},
            {"band": "i", "lambda_um": 0.768, "flux_ujy": 0.40, "flux_err_ujy": 0.05},
            {"band": "J", "lambda_um": 1.253, "flux_ujy": 1.85, "flux_err_ujy": 0.12},
            {"band": "H", "lambda_um": 1.645, "flux_ujy": 3.80, "flux_err_ujy": 0.20},
            {"band": "Ks", "lambda_um": 2.159, "flux_ujy": 6.40, "flux_err_ujy": 0.32},
            {"band": "CH1", "lambda_um": 3.550, "flux_ujy": 10.8, "flux_err_ujy": 0.55},
            {"band": "CH2", "lambda_um": 4.493, "flux_ujy": 12.6, "flux_err_ujy": 0.65},
        ],
        "local_starforming_z0_4": [
            {"band": "u", "lambda_um": 0.375, "flux_ujy": 2.8, "flux_err_ujy": 0.20},
            {"band": "g", "lambda_um": 0.487, "flux_ujy": 5.6, "flux_err_ujy": 0.30},
            {"band": "r", "lambda_um": 0.625, "flux_ujy": 8.4, "flux_err_ujy": 0.42},
            {"band": "i", "lambda_um": 0.768, "flux_ujy": 10.2, "flux_err_ujy": 0.50},
            {"band": "z", "lambda_um": 0.903, "flux_ujy": 11.4, "flux_err_ujy": 0.58},
            {"band": "J", "lambda_um": 1.253, "flux_ujy": 12.1, "flux_err_ujy": 0.62},
            {"band": "Ks", "lambda_um": 2.159, "flux_ujy": 9.8, "flux_err_ujy": 0.52},
        ],
    }

    log(f"EAZY/SEP: workflow={workflow}, preset={preset}, igm={igm_model}")

    eazy_res = None
    sep_res = None

    # --- 1. EAZY photometric redshift via eazy.templates + eazy.filters + eazy.igm ---
    if workflow in ("both", "photoz"):
        phot_raw = inputs_map.get("photometry")
        if phot_raw is not None and str(phot_raw).strip():
            fname, _, raw_bytes = _read_confined_bytes(phot_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Photometry table")
            bands = _parse_photometry(_decode_utf8(raw_bytes, "Photometry table"))
            phot_source = fname
        else:
            bands = preset_catalogs[preset]
            phot_source = f"preset:{preset}"

        wave_rest = np.geomspace(400.0, 60000.0, 900)  # Angstrom
        # 5 physical rest-frame galaxy templates (f_lambda units)
        # 0: Young starburst with Ly-continuum break + [OIII]/Halpha emission
        f_sb = (wave_rest / 3000.0) ** (-2.3) * np.where(wave_rest < 912.0, 0.01, 1.0)
        f_sb += 0.35 * np.exp(-0.5 * ((wave_rest - 5007.0) / 35.0) ** 2)
        f_sb += 0.25 * np.exp(-0.5 * ((wave_rest - 6563.0) / 40.0) ** 2)
        # 1: Intermediate star-forming disk
        f_sf = (wave_rest / 4500.0) ** (-1.5) * np.where(wave_rest < 912.0, 0.02, 1.0)
        f_sf *= np.where(wave_rest < 3646.0, 0.72, 1.0)
        # 2: Old quiescent elliptical (strong Dn4000 + cool Planck-like NIR bump)
        x_q = np.clip(14388.0 / ((wave_rest / 1.0e4) * 3800.0), 0.1, 60.0)
        bb_q = ((5000.0 / wave_rest) ** 4) / np.expm1(x_q)
        f_qu = bb_q / max(float(np.max(bb_q)), 1.0e-12) * np.where(wave_rest < 4000.0, 0.14, 1.0)
        f_qu *= np.where(wave_rest < 912.0, 0.001, 1.0)
        # 3: Dusty starburst (Calzetti-like UV attenuation + red NIR slope)
        f_du = (wave_rest / 5500.0) ** (-1.2) * np.exp(-1.9 * (5500.0 / np.maximum(wave_rest, 912.0) - 0.35).clip(0.0, 8.0))
        f_du *= np.where(wave_rest < 912.0, 0.005, 1.0)
        # 4: Post-starburst (sharp Balmer break at 3646 A)
        f_ps = (wave_rest / 4000.0) ** (-1.8) * np.where(wave_rest < 3646.0, 0.32, 1.0) * np.where(wave_rest < 912.0, 0.01, 1.0)

        t_names = [
            "Young Starburst (Ly-break + [OIII]/Ha)",
            "Intermediate Star-Forming Disk",
            "Old Quiescent Elliptical (Dn4000)",
            "Dusty Starburst (Av = 2.0)",
            "Post-Starburst (Balmer Break)",
        ]
        eazy_templs = [
            eazy_templates.Template(arrays=(wave_rest, arr), name=nm)
            for arr, nm in zip((f_sb, f_sf, f_qu, f_du, f_ps), t_names)
        ]

        filts = []
        for b in bands:
            lam_a = b["lambda_um"] * 1.0e4
            fw = np.linspace(lam_a * 0.88, lam_a * 1.12, 25)
            ft = np.hanning(27)[1:-1] + 0.25
            filts.append(eazy_filters.FilterDefinition(name=b["band"], wave=fw, throughput=ft))

        if igm_model == "inoue14":
            igm_obj = eazy_igm.Inoue14()
        elif igm_model == "asada24":
            igm_obj = eazy_igm.Asada24()
        else:
            igm_obj = None

        f_obs = np.array([b["flux_ujy"] for b in bands], dtype=float)
        f_err = np.array([b["flux_err_ujy"] for b in bands], dtype=float)
        sig_tot = np.sqrt(f_err ** 2 + (sys_err * np.maximum(f_obs, 0.0)) ** 2)
        inv_sig = 1.0 / np.maximum(sig_tot, 1.0e-30)

        zgrid = np.arange(z_min, z_max + 0.5 * z_step, z_step)
        zgrid = zgrid[zgrid <= z_max + 1.0e-9]
        t_flux_mat = np.array([np.asarray(tm.flux[0], dtype=float) for tm in eazy_templs])
        n_t = len(eazy_templs)
        n_f = len(filts)
        chi2_grid = np.empty(len(zgrid), dtype=float)
        coeffs_grid = np.empty((len(zgrid), n_t), dtype=float)
        model_flux_grid = np.empty((len(zgrid), n_f), dtype=float)
        trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")

        for iz, zv in enumerate(zgrid):
            w_obs = wave_rest * (1.0 + float(zv))
            if igm_obj is not None:
                trans = np.asarray(igm_obj.full_IGM(float(zv), w_obs), dtype=float)
                f_igm = t_flux_mat * trans[None, :]
            else:
                f_igm = t_flux_mat
            A = np.empty((n_f, n_t), dtype=float)
            for jf, fl in enumerate(filts):
                fw = fl.wave
                ft = fl.throughput
                f_interp = np.array([np.interp(fw, w_obs, f_igm[k], left=0.0, right=0.0) for k in range(n_t)])
                num = trapz(f_interp * (fw * ft)[None, :], fw, axis=1)
                den = max(float(trapz(ft / fw, fw)), 1.0e-30)
                A[jf, :] = num / (den * 2.99792458e18 * ((1.0 + float(zv)) ** 2))
            Aw = A * inv_sig[:, None]
            bw = f_obs * inv_sig
            c_fit, _ = nnls_fn(Aw, bw)
            pred_f = A @ c_fit
            chi2_grid[iz] = float(np.sum(((f_obs - pred_f) * inv_sig) ** 2))
            coeffs_grid[iz, :] = c_fit
            model_flux_grid[iz, :] = pred_f

        chi2_min = float(np.min(chi2_grid))
        best_iz = int(np.argmin(chi2_grid))
        z_peak = float(zgrid[best_iz])
        lnp = -0.5 * (chi2_grid - chi2_min)
        pz_unnorm = np.exp(np.clip(lnp, -80.0, 0.0))
        area = max(float(trapz(pz_unnorm, zgrid)), 1.0e-30)
        pz = pz_unnorm / area

        # Cumulative posterior for z_16, z_med, z_84
        dz_arr = np.diff(zgrid)
        cdf = np.zeros_like(zgrid)
        if len(zgrid) > 1:
            cdf[1:] = np.cumsum(0.5 * (pz[:-1] + pz[1:]) * dz_arr)
            if cdf[-1] > 0.0:
                cdf /= cdf[-1]
        z_16 = float(np.interp(0.16, cdf, zgrid))
        z_med = float(np.interp(0.50, cdf, zgrid))
        z_84 = float(np.interp(0.84, cdf, zgrid))

        half_w = odds_dz * (1.0 + z_peak)
        odds_mask = np.abs(zgrid - z_peak) <= half_w
        odds_val = float(trapz(pz[odds_mask], zgrid[odds_mask])) if np.sum(odds_mask) >= 2 else float(pz[best_iz] * z_step)
        odds_val = max(0.0, min(1.0, odds_val))

        best_c = coeffs_grid[best_iz]
        c_sum = max(float(np.sum(best_c)), 1.0e-30)
        best_weights = [
            {"template": nm, "fraction": round(float(best_c[k] / c_sum), 4)}
            for k, nm in enumerate(t_names)
        ]

        eazy_best_pred = model_flux_grid[best_iz]
        band_fits = [
            {
                "band": bands[j]["band"],
                "lambda_um": bands[j]["lambda_um"],
                "obs_flux_ujy": bands[j]["flux_ujy"],
                "obs_err_ujy": bands[j]["flux_err_ujy"],
                "model_flux_ujy": round(float(eazy_best_pred[j]), 5),
            }
            for j in range(n_f)
        ]
        # Downsample p(z) table for compact JSON/table storage while preserving exact z_peak bin
        stride = max(1, len(zgrid) // 120)
        pz_indices = sorted(set(range(0, len(zgrid), stride)) | {best_iz})
        pz_curve = [
            {"z": round(float(zgrid[i]), 4), "pz": round(float(pz[i]), 6), "chi2": round(float(chi2_grid[i]), 4)}
            for i in pz_indices
        ]

        eazy_res = {
            "eazy_version": eazy_version,
            "input_source": phot_source,
            "igm_model": igm_model,
            "z_peak": round(z_peak, 4),
            "z_med": round(z_med, 4),
            "z_16": round(z_16, 4),
            "z_84": round(z_84, 4),
            "odds": round(odds_val, 4),
            "chi2_min": round(chi2_min, 4),
            "reduced_chi2": round(chi2_min / max(1, n_f - 1), 4),
            "n_bands": n_f,
            "template_weights": best_weights,
            "band_fits": band_fits,
            "pz_curve": pz_curve,
        }
        if _plot_data is not None:
            _plot_data["zgrid"] = zgrid.tolist()
            _plot_data["pz"] = pz.tolist()
            _plot_data["band_fits"] = band_fits

    # --- 2. SEP 2D background subtraction & source extraction ---
    if workflow in ("both", "extract"):
        img_raw = inputs_map.get("image")
        if img_raw is not None and str(img_raw).strip():
            fname_img, suffix_img, raw_img_bytes = _read_confined_bytes(
                img_raw, {".fits", ".csv", ".tsv", ".dat", ".txt"}, 32_000_000, "2D image"
            )
            data, img_mask = _parse_image_2d(suffix_img, raw_img_bytes)
            img_source = fname_img
        else:
            rng = np.random.default_rng(seed)
            sky_level = 120.0
            sky_rms = 2.5
            sigma_psf = 3.0 / 2.354820045
            data = rng.normal(loc=sky_level, scale=sky_rms, size=(image_size, image_size)).astype(np.float64)
            yy, xx = np.mgrid[:image_size, :image_size]
            margin = max(10, int(round(3.5 * sigma_psf)))
            for idx_s in range(n_synth_src):
                cx = float(rng.uniform(margin, image_size - margin))
                cy = float(rng.uniform(margin, image_size - margin))
                amp = float(sky_rms * (12.0 + 4.0 * idx_s))
                sig_s = sigma_psf * float(rng.uniform(0.9, 1.4))
                data += amp * np.exp(-0.5 * ((xx - cx) ** 2 + (yy - cy) ** 2) / (sig_s * sig_s))
            data = np.ascontiguousarray(data, dtype=np.float64)
            img_mask = None
            img_source = "synthetic_field"

        bkg = sep_mod.Background(data, mask=img_mask) if img_mask is not None else sep_mod.Background(data)
        data_sub = data - np.asarray(bkg.back(), dtype=np.float64)
        global_bkg = float(bkg.globalback)
        raw_rms = float(bkg.globalrms)
        if not math.isfinite(raw_rms):
            raise ValueError("SEP background RMS is non-finite")
        global_rms = max(raw_rms, 1.0e-30)
        extract_kw = {"err": global_rms, "minarea": detect_minarea}
        if img_mask is not None:
            extract_kw["mask"] = img_mask
        objects = sep_mod.extract(data_sub, detect_thresh, **extract_kw)
        n_det = int(len(objects))
        sources = []
        if n_det > 0:
            ap_kw = {"err": global_rms}
            kr_kw = {}
            ell_kw = {"subpix": 1, "err": global_rms}
            r50_kw = {"subpix": 5}
            if img_mask is not None:
                ap_kw["mask"] = img_mask
                kr_kw["mask"] = img_mask
                ell_kw["mask"] = img_mask
                r50_kw["mask"] = img_mask
            flux_ap, ferr_ap, flag_ap = sep_mod.sum_circle(
                data_sub, objects["x"], objects["y"], aperture_r, **ap_kw
            )
            kr, _ = sep_mod.kron_radius(
                data_sub, objects["x"], objects["y"], objects["a"], objects["b"], objects["theta"], 6.0, **kr_kw
            )
            kr_arr = np.asarray(kr, dtype=float)
            kr_safe = np.where(np.isfinite(kr_arr), np.maximum(kr_arr, 1.5), 1.5)
            flux_auto, ferr_auto, flag_auto = sep_mod.sum_ellipse(
                data_sub,
                objects["x"],
                objects["y"],
                objects["a"],
                objects["b"],
                objects["theta"],
                2.5 * kr_safe,
                **ell_kw,
            )
            flux_auto_arr = np.asarray(flux_auto, dtype=float)
            pos_flux = np.isfinite(flux_auto_arr) & (flux_auto_arr > 0.0)
            norm_flux = np.where(pos_flux, flux_auto_arr, 1.0)
            r50, _ = sep_mod.flux_radius(
                data_sub,
                objects["x"],
                objects["y"],
                6.0 * np.maximum(objects["a"], 1.0),
                0.5,
                normflux=norm_flux,
                **r50_kw,
            )
            r50_arr = np.where(pos_flux, np.asarray(r50, dtype=float), np.nan)
            has_obj_flag = "flag" in (objects.dtype.names or ())
            order = np.argsort(-np.where(np.isfinite(flux_auto_arr), flux_auto_arr, -np.inf))

            def _fmt_flux(v):
                fv = fin(v)
                if fv is None:
                    return None
                return round(fv, 3) if abs(fv) >= 1.0 else fv

            for rank, idx in enumerate(order[:64], start=1):
                fa = float(flux_auto_arr[idx])
                fea = float(ferr_auto[idx])
                fap = float(flux_ap[idx])
                mag_auto = round(mag_zp - 2.5 * math.log10(fa), 4) if (math.isfinite(fa) and fa > 0.0) else None
                snr_val = round(fa / fea, 2) if (math.isfinite(fa) and math.isfinite(fea) and fea > 0.0) else None
                a_px = float(objects["a"][idx])
                b_px = float(objects["b"][idx])
                ellip = 1.0 - b_px / max(a_px, 1.0e-30)
                obj_flag = int(objects["flag"][idx]) if has_obj_flag else 0
                sources.append({
                    "id": rank,
                    "x_px": round(float(objects["x"][idx]), 3),
                    "y_px": round(float(objects["y"][idx]), 3),
                    "flux_auto_adu": _fmt_flux(fa),
                    "flux_auto_err_adu": _fmt_flux(fea),
                    "flux_aper_adu": _fmt_flux(fap),
                    "snr": snr_val,
                    "mag_auto": mag_auto,
                    "kron_radius_px": round(float(kr_safe[idx]), 3),
                    "flux_radius_r50_px": fin(round(float(r50_arr[idx]), 3)) if math.isfinite(r50_arr[idx]) else None,
                    "ellipticity": round(max(0.0, min(1.0, ellip)), 4),
                    "flag": int(obj_flag | int(flag_auto[idx]) | int(flag_ap[idx])),
                })

        sep_res = {
            "sep_version": sep_version,
            "input_source": img_source,
            "image_shape": [int(data.shape[0]), int(data.shape[1])],
            "aperture_radius_px": aperture_r,
            "global_background_adu": round(global_bkg, 4),
            "global_rms_adu": round(global_rms, 4) if abs(global_rms) >= 1.0e-3 else global_rms,
            "n_detected": n_det,
            "sources": sources,
        }
        if _plot_data is not None:
            _plot_data["data_sub"] = data_sub.tolist()
            _plot_data["sources"] = sources
            _plot_data["aperture_radius_px"] = aperture_r

    return {
        "eazy_version": eazy_version,
        "sep_version": sep_version,
        "workflow": workflow,
        "z_peak": eazy_res["z_peak"] if eazy_res is not None else None,
        "z_med": eazy_res["z_med"] if eazy_res is not None else None,
        "odds": eazy_res["odds"] if eazy_res is not None else None,
        "n_detected": sep_res["n_detected"] if sep_res is not None else None,
        "eazy": eazy_res,
        "sep": sep_res,
    }


def _figure(res, png_path, plot_data=None):
    """Plot EAZY p(z) / SED fit and/or SEP 2D source detections."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else {}
    has_ez = res.get("eazy") is not None
    has_sep = res.get("sep") is not None
    ncols = 2 if (has_ez and has_sep) else 1
    fig, axes = plt.subplots(1, ncols, figsize=(5.2 * ncols, 4.4), dpi=120)
    if ncols == 1:
        axes = [axes]
    ax_idx = 0

    if has_ez:
        ax = axes[ax_idx]
        ax_idx += 1
        zg = np.asarray(src.get("zgrid") or [p["z"] for p in res["eazy"]["pz_curve"]], dtype=float)
        pz = np.asarray(src.get("pz") or [p["pz"] for p in res["eazy"]["pz_curve"]], dtype=float)
        ax.plot(zg, pz, color="#1d4ed8", lw=1.8, label="EAZY p(z)")
        ax.fill_between(zg, 0.0, pz, color="#93c5fd", alpha=0.4)
        ax.axvline(res["eazy"]["z_peak"], color="#dc2626", ls="--", lw=1.3, label=f"z_peak = {res['eazy']['z_peak']:.2f}")
        ax.set_xlabel("Redshift z")
        ax.set_ylabel("p(z)")
        ax.set_title(f"EAZY Photo-z (ODDS = {res['eazy']['odds']:.2f})")
        ax.legend(frameon=False, fontsize=8)

    if has_sep:
        ax = axes[ax_idx]
        img = np.asarray(src.get("data_sub", np.zeros((32, 32))), dtype=float)
        rms = max(float(res["sep"]["global_rms_adu"]), 1.0e-30)
        ap_r = float(src.get("aperture_radius_px") or res["sep"].get("aperture_radius_px") or 4.0)
        ax.imshow(img, origin="lower", cmap="gray_r", vmin=-2.0 * rms, vmax=10.0 * rms)
        for s in res["sep"]["sources"]:
            circ = plt.Circle((s["x_px"], s["y_px"]), radius=ap_r, fill=False, edgecolor="#ef4444", lw=1.2)
            ax.add_patch(circ)
        ax.set_xlabel("x (px)")
        ax.set_ylabel("y (px)")
        ax.set_title(f"SEP Sources (N = {res['sep']['n_detected']})")

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze(ctx, inputs, options):
    ctx.progress(None, f"running EAZY / SEP ({options['workflow']})")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    if res["eazy_version"] is not None:
        ctx.engine("photometric redshift", "eazy", res["eazy_version"], module="eazy")
    if res["sep_version"] is not None:
        ctx.engine("2D source extraction", "sep", res["sep_version"], module="sep")
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [["Workflow", res["workflow"], ""]]
    if res["eazy"] is not None:
        ez = res["eazy"]
        sum_rows.extend([
            ["EAZY z_peak", ez["z_peak"], ""],
            ["EAZY z_med (68% CI)", f"{ez['z_med']} [{ez['z_16']}, {ez['z_84']}]", ""],
            ["EAZY ODDS", ez["odds"], ""],
            ["EAZY reduced chi2", ez["reduced_chi2"], ""],
        ])
    if res["sep"] is not None:
        sp = res["sep"]
        sum_rows.extend([
            ["SEP detected sources", sp["n_detected"], ""],
            ["SEP global background", sp["global_background_adu"], "ADU"],
            ["SEP background RMS", sp["global_rms_adu"], "ADU"],
        ])
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "EAZY / SEP summary")

    if res["eazy"] is not None:
        pz_cols = [
            {"id": "z", "label": "z"},
            {"id": "pz", "label": "p(z)"},
            {"id": "chi2", "label": "chi2"},
        ]
        rel = ctx.write_json(
            "pz.json",
            _table(pz_cols, [[r[c["id"]] for c in pz_cols] for r in res["eazy"]["pz_curve"]]),
        )
        ctx.artifact("table", rel, "EAZY redshift posterior p(z)")

    if res["sep"] is not None:
        src_cols = [
            {"id": "id", "label": "ID"},
            {"id": "x_px", "label": "x", "unit": "px"},
            {"id": "y_px", "label": "y", "unit": "px"},
            {"id": "flux_auto_adu", "label": "FLUX_AUTO", "unit": "ADU"},
            {"id": "snr", "label": "S/N"},
            {"id": "mag_auto", "label": "MAG_AUTO", "unit": "mag"},
            {"id": "kron_radius_px", "label": "R_Kron", "unit": "px"},
            {"id": "flux_radius_r50_px", "label": "R_50", "unit": "px"},
        ]
        rel = ctx.write_json(
            "sources.json",
            _table(src_cols, [[r[c["id"]] for c in src_cols] for r in res["sep"]["sources"]]),
        )
        ctx.artifact("table", rel, "SEP extracted source catalog")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting EAZY p(z) and SEP detections")
        try:
            _figure(res, ctx.out_dir / "eazy_sep.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/eazy_sep.png", "EAZY p(z) & SEP source detections")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "eazy_version": res["eazy_version"],
        "sep_version": res["sep_version"],
        "z_peak": res["z_peak"],
        "odds": res["odds"],
        "n_detected": res["n_detected"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with eazy/sep directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight EAZY / SEP lab run directly.\n\n'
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
        "    print('z_peak =', res['z_peak'], 'n_detected =', res['n_detected'])\n"
    )
