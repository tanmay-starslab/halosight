"""GALFIT / statmorph lab adapter: 2D galaxy morphology via statmorph + external GALFIT binary preflight.

`preflight_galfit` and `compute` are self-contained (stdlib, numpy, statmorph, optional astropy/photutils)
so the exported run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_galfit(require_binary=False):
    """Locate the external compiled GALFIT binary (GALFIT_EXE or galfit on PATH)."""
    import os
    import shutil
    from pathlib import Path

    install_msg = (
        "needs galfit, not installed. Official install: download the compiled GALFIT binary from "
        "https://users.obs.carnegiescience.edu/peng/work/galfit/galfit.html (non-redistributable), "
        "set GALFIT_EXE or add `galfit` to PATH. Note: `mode='statmorph'` runs 2D Sersic + CAS + "
        "Gini-M20 galaxy morphology via the `statmorph` Python companion without the GALFIT binary."
    )

    def _resolve_exe(env_vars, candidates):
        for var in env_vars:
            raw = os.environ.get(var)
            if raw is None:
                continue
            val = raw.strip()
            if not val or "\x00" in val or any(ord(c) < 32 for c in val):
                continue
            if os.sep not in val and "/" not in val:
                found = shutil.which(val)
                if found:
                    fp = Path(found)
                    if fp.is_file() and os.access(fp, os.X_OK):
                        return fp.resolve()
                continue
            p = Path(val)
            if p.is_file() and os.access(p, os.X_OK):
                return p.resolve()
        for name in candidates:
            found = shutil.which(name)
            if found:
                fp = Path(found)
                if fp.is_file() and os.access(fp, os.X_OK):
                    return fp.resolve()
        return None

    exe = _resolve_exe(["GALFIT_EXE"], ["galfit", "galfit.exe"])
    if exe is None:
        if require_binary:
            raise RuntimeError(install_msg)
        return {
            "ok": False,
            "executable": None,
            "name": None,
            "note": install_msg,
        }
    return {
        "ok": True,
        "executable": str(exe),
        "name": exe.name,
        "note": f"Detected external GALFIT binary: {exe.name}",
    }


def compute(inputs, opt, log=print, _plot_data=None):
    """Run 2D galaxy morphology with statmorph or execute the external galfit binary."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import subprocess
    import tempfile

    if isinstance(inputs, (str, Path)):
        inputs_map = {"image": str(inputs)}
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

    presets_cfg = {
        "exp_disk_n1": (1.0, 8.5, 0.72, 32.0, 120.0),
        "devaucouleurs_n4": (4.0, 6.5, 0.82, -18.0, 220.0),
        "bulge_disk_spiral": (3.2, 4.2, 0.85, 25.0, 180.0),
        "compact_red_nugget": (3.8, 2.8, 0.78, 12.0, 260.0),
        "merger_asymmetric": (1.6, 6.2, 0.65, -40.0, 140.0),
    }

    mode = str(opt.get("mode", "auto")).strip().lower()
    if mode not in ("auto", "statmorph", "galfit_binary"):
        raise ValueError(f"Unsupported mode {mode!r}; expected auto, statmorph, or galfit_binary")
    preset = str(opt.get("preset", "exp_disk_n1")).strip().lower()
    if preset not in presets_cfg:
        raise ValueError(f"Unsupported preset {preset!r}")
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    psf_fwhm_px = float(opt.get("psf_fwhm_px", 2.2))
    gain = float(opt.get("gain", 100.0))
    snr = float(opt.get("snr", 80.0))
    include_exp_disk = bool(opt.get("include_exp_disk", False))
    seed = int(opt.get("seed", 42))

    for pname, val in (("psf_fwhm_px", psf_fwhm_px), ("gain", gain), ("snr", snr)):
        if not math.isfinite(val):
            raise ValueError(f"GALFIT parameter {pname!r} must be finite")
    if not (0.0 <= psf_fwhm_px <= 10.0):
        raise ValueError("psf_fwhm_px must be in [0.0, 10.0]")
    if not (1.0 <= gain <= 100000.0):
        raise ValueError("gain must be in [1.0, 100000.0]")
    if not (5.0 <= snr <= 500.0):
        raise ValueError("snr must be in [5.0, 500.0]")

    warnings = []
    img_raw_bin = inputs_map.get("image")
    if mode == "galfit_binary" and img_raw_bin is not None and str(img_raw_bin).strip():
        raise ValueError(
            "mode='galfit_binary' runs model generation or an uploaded galfit_feedme file and cannot fit "
            "an uploaded 'image' directly; use mode='statmorph' or 'auto' to fit uploaded images."
        )

    bin_preflight = preflight_galfit(require_binary=(mode == "galfit_binary"))

    if mode == "galfit_binary":
        exe_path = bin_preflight["executable"]
        feedme_raw = inputs_map.get("galfit_feedme")
        if feedme_raw is not None and str(feedme_raw).strip():
            fm_path, fm_bytes = _confine_and_stat(
                feedme_raw, {".feedme", ".txt", ".in"}, 4_000_000, "GALFIT feedme config", read_bytes=True
            )
            feedme_text = fm_bytes.decode("utf-8")
            feedme_source = f"uploaded:{fm_path.name}"
        else:
            n_idx, r_e, q_val, pa_deg, _amp = presets_cfg[preset]
            feedme_text = (
                "A) none\n"
                "B) imgblock.fits\n"
                "C) none\n"
                "D) none\n"
                "0) sersic\n"
                "1) 32.0 32.0 1 1\n"
                "3) 18.5 1\n"
                f"4) {r_e:.3f} 1\n"
                f"5) {n_idx:.3f} 1\n"
                f"9) {q_val:.3f} 1\n"
                f"10) {pa_deg:.2f} 1\n"
                "Z) 0\n"
            )
            feedme_source = f"generated:{preset}"

        log(f"Running external GALFIT executable: {bin_preflight['name']}")
        with tempfile.TemporaryDirectory(prefix="cgs-galfit-bin-") as tmpdir:
            tmp = Path(tmpdir)
            feedme_file = tmp / "galfit.feedme"
            feedme_file.write_text(feedme_text, encoding="utf-8")
            proc = subprocess.run(
                [exe_path, str(feedme_file)],
                cwd=tmpdir,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
                raise RuntimeError(
                    f"GALFIT exited with code {proc.returncode}: {' | '.join(detail)}"
                )
            out_lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
            return {
                "toolkit": "galfit",
                "engine": "galfit_binary",
                "executable": bin_preflight["name"],
                "statmorph_version": None,
                "compiled_galfit_binary_used": True,
                "galfit_binary_installed": True,
                "galfit_binary_note": bin_preflight["note"],
                "input_source": feedme_source,
                "returncode": int(proc.returncode),
                "output_lines": len(out_lines),
                "stdout_tail": "\n".join(out_lines[-10:]),
                "warnings": warnings,
            }

    feedme_ignored = inputs_map.get("galfit_feedme")
    if feedme_ignored is not None and str(feedme_ignored).strip():
        warnings.append("Uploaded galfit_feedme is only executed in mode='galfit_binary'; ignored in statmorph mode")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import numpy as np
            import statmorph
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'statmorph' (or 'numpy'). Install the 'sed' managed environment "
            "(or run: pip install statmorph photutils astropy). Note: running GALFIT itself also "
            "requires the external compiled 'galfit' binary (GALFIT_EXE)."
        ) from exc

    try:
        sm_version = meta.version("statmorph")
    except Exception:
        sm_version = str(getattr(statmorph, "__version__", "installed"))

    max_pixels = 2_000_000

    def _parse_2d_ascii(raw_text):
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        grid = []
        ncols = None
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
            if not parts:
                continue
            try:
                vals = [float(p) for p in parts]
            except ValueError as exc:
                raise ValueError(f"2D ASCII image row {line_no} contains non-numeric entry: {exc}") from exc
            if any(not math.isfinite(v) for v in vals):
                raise ValueError(f"2D ASCII image row {line_no} contains non-finite values")
            if ncols is None:
                ncols = len(vals)
                if ncols < 8:
                    raise ValueError(f"2D ASCII image must have at least 8 columns (got {ncols})")
            elif len(vals) != ncols:
                raise ValueError(
                    f"2D ASCII image row {line_no} has {len(vals)} columns, expected rectangular width {ncols}"
                )
            grid.append(vals)
        if len(grid) < 8:
            raise ValueError(f"2D ASCII image must have at least 8 rows (got {len(grid)})")
        if len(grid) * (ncols or 0) > max_pixels:
            raise ValueError(f"2D ASCII image exceeds maximum pixel count ({max_pixels})")
        return np.asarray(grid, dtype=np.float64)

    img_raw = inputs_map.get("image")
    if img_raw is not None and str(img_raw).strip():
        img_ext = Path(str(img_raw).strip()).suffix.lower()
        is_ascii = img_ext in {".csv", ".tsv", ".dat", ".txt"}
        img_path, img_bytes = _confine_and_stat(
            img_raw,
            {".fits", ".fit", ".csv", ".tsv", ".dat", ".txt"},
            64_000_000,
            "2D galaxy image",
            read_bytes=is_ascii,
        )
        if is_ascii:
            img = _parse_2d_ascii(img_bytes.decode("utf-8"))
            input_source = f"uploaded_grid:{img_path.name}"
        else:
            try:
                from astropy.io import fits
            except ImportError as exc:
                raise ImportError("Reading 2D FITS images requires 'astropy' in the 'sed' environment") from exc
            img = None
            with fits.open(str(img_path), memmap=False) as hdul:
                for hdu in hdul:
                    data = getattr(hdu, "data", None)
                    if data is not None and getattr(data, "ndim", 0) == 2:
                        img = np.asarray(data, dtype=np.float64)
                        break
            if img is None or img.size == 0 or img.shape[0] < 8 or img.shape[1] < 8 or img.size > max_pixels:
                raise ValueError(
                    f"FITS file {img_path.name!r} does not contain a valid 2D image (>=8x8, <= {max_pixels} px)"
                )
            input_source = f"uploaded_fits:{img_path.name}"
    else:
        n_idx, r_e, q_val, pa_deg, amp = presets_cfg[preset]
        ny, nx = 64, 64
        yy, xx = np.mgrid[0:ny, 0:nx].astype(np.float64)
        cx, cy = (nx - 1) * 0.5, (ny - 1) * 0.5
        pa_rad = math.radians(pa_deg)
        sin_p, cos_p = math.sin(pa_rad), math.cos(pa_rad)
        dx = xx - cx
        dy = yy - cy
        x_rot = dx * sin_p + dy * cos_p
        y_rot = -dx * cos_p + dy * sin_p
        r_ell = np.sqrt(x_rot ** 2 + (y_rot / max(q_val, 0.1)) ** 2)
        bn = max(0.1, 2.0 * n_idx - 1.0 / 3.0 + 4.0 / (405.0 * n_idx))
        img = amp * np.exp(-bn * (np.power(np.maximum(r_ell, 0.25) / r_e, 1.0 / n_idx) - 1.0))
        if include_exp_disk or preset == "bulge_disk_spiral":
            r_d = np.sqrt(x_rot ** 2 + (y_rot / 0.58) ** 2)
            img = img + (amp * 0.45) * np.exp(-r_d / 10.5)
        if preset == "merger_asymmetric":
            r2 = np.sqrt((xx - (cx + 9.5)) ** 2 + (yy - (cy - 7.0)) ** 2)
            img = img + (amp * 0.72) * np.exp(-r2 / 4.2)
        if psf_fwhm_px > 0.0:
            try:
                from astropy.convolution import Gaussian2DKernel, convolve
                kernel = Gaussian2DKernel(x_stddev=psf_fwhm_px / 2.354820045)
                img = convolve(img, kernel, boundary="extend")
            except Exception as exc:
                warnings.append(f"PSF convolution skipped ({exc}); using unconvolved synthetic cutout")
        peak = float(np.max(img))
        noise_sigma = max(1e-6, peak / snr)
        rng = np.random.default_rng(seed)
        img = np.asarray(img + rng.normal(0.0, noise_sigma, size=img.shape), dtype=np.float64)
        input_source = f"preset:{preset}"

    log(f"Running statmorph {sm_version} on {input_source} (shape={img.shape[0]}x{img.shape[1]})")
    img = np.nan_to_num(img, nan=0.0, posinf=0.0, neginf=0.0)
    bg = float(np.median(img))
    img_sub = img - bg
    sigma = float(np.std(img_sub)) or 1.0

    ny, nx = img_sub.shape
    threshold = 1.5 * sigma
    labels = None
    try:
        from photutils.segmentation import detect_sources
        seg = detect_sources(img_sub, threshold=threshold, npixels=5)
        if seg is not None and seg.nlabels > 0:
            labels = np.asarray(seg.data, dtype=np.int32)
    except Exception as exc:
        warnings.append(f"photutils segmentation unavailable ({exc}); falling back to scipy.ndimage")
        labels = None
    if labels is None:
        try:
            from scipy import ndimage
            labeled, nfeat = ndimage.label(img_sub > threshold)
            if nfeat > 0:
                labels = np.asarray(labeled, dtype=np.int32)
        except Exception as exc:
            warnings.append(f"scipy.ndimage segmentation unavailable ({exc}); falling back to circular aperture")
            labels = None
    segmap = None
    if labels is not None:
        uniq = [int(lbl) for lbl in np.unique(labels) if int(lbl) > 0]
        if uniq:
            c_lbl = int(labels[ny // 2, nx // 2])
            if c_lbl > 0 and int(np.sum(labels == c_lbl)) >= 9:
                best_lbl = c_lbl
            else:
                best_lbl = max(uniq, key=lambda lbl: float(np.sum(np.maximum(img_sub[labels == lbl], 0.0))))
            cand_seg = (labels == best_lbl).astype(np.int32)
            if int(np.sum(cand_seg)) >= 9:
                segmap = cand_seg
    if segmap is None:
        yy, xx = np.ogrid[:ny, :nx]
        r2 = (yy - ny / 2.0) ** 2 + (xx - nx / 2.0) ** 2
        segmap = (r2 <= max(9.0, (min(ny, nx) * 0.25) ** 2)).astype(np.int32)

    psf_array = None
    if psf_fwhm_px > 0.0:
        try:
            from astropy.convolution import Gaussian2DKernel
            psf_kernel = Gaussian2DKernel(x_stddev=psf_fwhm_px / 2.354820045)
            psf_kernel.normalize()
            psf_array = np.asarray(psf_kernel.array, dtype=np.float64)
        except Exception as exc:
            warnings.append(f"PSF kernel construction skipped ({exc}); running statmorph without PSF")
            psf_array = None

    kwargs = {"gain": gain}
    if psf_array is not None:
        kwargs["psf"] = psf_array

    morphs = statmorph.source_morphology(img_sub, segmap, **kwargs)
    if not morphs:
        raise ValueError(f"statmorph returned no valid morphology for {input_source}")
    m = morphs[0]

    gini = fin(getattr(m, "gini", None))
    m20 = fin(getattr(m, "m20", None))
    conc = fin(getattr(m, "concentration", None))
    asym = fin(getattr(m, "asymmetry", None))
    smooth = fin(getattr(m, "smoothness", None))
    s_g_m20 = (gini + 0.14 * m20 - 0.33) if (gini is not None and m20 is not None) else None
    is_merger = bool((s_g_m20 is not None and s_g_m20 > 0.0) or (asym is not None and asym > 0.35))
    if is_merger:
        morph_class = "Merger / Disturbed"
    elif (conc is not None and conc >= 3.5) or (
        gini is not None and m20 is not None and m20 <= -1.67 and gini >= 0.14 * m20 + 0.80
    ):
        morph_class = "Early-Type (E/S0)"
    else:
        morph_class = "Late-Type (Disk / Spiral)"

    sersic_theta = fin(getattr(m, "sersic_theta", None))
    sersic_pa_deg = round(math.degrees(sersic_theta), 3) if sersic_theta is not None else None
    sersic_ellip = fin(getattr(m, "sersic_ellip", None))
    sersic_q = round(1.0 - sersic_ellip, 4) if sersic_ellip is not None else None

    if _plot_data is not None:
        _plot_data["img_sub"] = img_sub
        _plot_data["segmap"] = segmap

    return {
        "toolkit": "galfit",
        "engine": "statmorph",
        "executable": bin_preflight["name"],
        "statmorph_version": sm_version,
        "compiled_galfit_binary_used": False,
        "galfit_binary_installed": bool(bin_preflight["ok"]),
        "galfit_binary_note": bin_preflight["note"],
        "input_source": input_source,
        "shape": [int(ny), int(nx)],
        "gini": round(gini, 4) if gini is not None else None,
        "m20": round(m20, 4) if m20 is not None else None,
        "concentration": round(conc, 4) if conc is not None else None,
        "asymmetry": round(asym, 4) if asym is not None else None,
        "smoothness": round(smooth, 4) if smooth is not None else None,
        "sersic_n": round(fin(getattr(m, "sersic_n", None)), 4) if fin(getattr(m, "sersic_n", None)) is not None else None,
        "sersic_rhalf": round(fin(getattr(m, "sersic_rhalf", None)), 4) if fin(getattr(m, "sersic_rhalf", None)) is not None else None,
        "sersic_q": sersic_q,
        "sersic_pa_deg": sersic_pa_deg,
        "rpetro_circ": round(fin(getattr(m, "rpetro_circ", None)), 4) if fin(getattr(m, "rpetro_circ", None)) is not None else None,
        "rhalf_circ": round(fin(getattr(m, "rhalf_circ", None)), 4) if fin(getattr(m, "rhalf_circ", None)) is not None else None,
        "s_g_m20": round(s_g_m20, 4) if s_g_m20 is not None else None,
        "is_merger": is_merger,
        "morph_class": morph_class,
        "warnings": warnings,
    }


def _figure(res, png_path, plot_data=None):
    import numpy as np

    img_sub = (plot_data or {}).get("img_sub")
    segmap = (plot_data or {}).get("segmap")
    if img_sub is None:
        return
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(8.8, 3.8), dpi=160)
        ax0.imshow(np.arcsinh(np.maximum(img_sub, 0.0)), origin="lower", cmap="magma")
        ax0.set_title(f"Galaxy cutout ({res['input_source']})")
        ax0.set_xlabel("x (px)")
        ax0.set_ylabel("y (px)")

        if segmap is not None:
            ax1.imshow(segmap, origin="lower", cmap="viridis")
        ax1.set_title(f"Segmentation (n={res.get('sersic_n')}, C={res.get('concentration')})")
        ax1.set_xlabel("x (px)")
        ax1.set_ylabel("y (px)")

        fig.tight_layout()
        fig.savefig(png_path)
        plt.close(fig)
        return
    except ImportError:
        pass

    import struct
    import zlib
    from pathlib import Path

    arr = np.asarray(img_sub, dtype=float)
    arr = np.arcsinh(np.maximum(arr, 0.0))
    vmax = float(np.max(arr)) or 1.0
    norm = np.clip((arr / vmax) * 255.0, 0, 255).astype(np.uint8)
    h_px, w_px = norm.shape
    rgb = np.stack([norm, norm, norm], axis=-1)
    raw = b"".join(b"\x00" + rgb[row].tobytes() for row in range(h_px))

    def _chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w_px, h_px, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")
    Path(png_path).write_bytes(png_bytes)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def fit(ctx, inputs, options):
    ctx.progress(None, f"running GALFIT / statmorph ({options['mode']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    if res.get("compiled_galfit_binary_used"):
        ctx.engine("2D Sersic surface brightness fit", "galfit", res["executable"])
    else:
        ctx.engine("2D galaxy morphology", "statmorph", res["statmorph_version"], module="statmorph")
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    if res.get("compiled_galfit_binary_used"):
        rows = [
            ["Engine", res["engine"], ""],
            ["Executable", res["executable"], ""],
            ["Input source", res["input_source"], ""],
            ["Exit code", res["returncode"], ""],
            ["Output lines", res["output_lines"], ""],
        ]
    else:
        rows = [
            ["Engine", res["engine"], ""],
            ["Input source", res["input_source"], ""],
            ["Morphology class", res["morph_class"], ""],
            ["Sersic n", res["sersic_n"], ""],
            ["Sersic R_half", res["sersic_rhalf"], "px"],
            ["Axis ratio q", res["sersic_q"], ""],
            ["Gini", res["gini"], ""],
            ["M20", res["m20"], ""],
            ["Concentration C", res["concentration"], ""],
            ["Asymmetry A", res["asymmetry"], ""],
            ["Smoothness S", res["smoothness"], ""],
            ["GALFIT binary installed", res["galfit_binary_installed"], ""],
        ]
    rel = ctx.write_json("summary.json", _table(cols, rows))
    ctx.artifact("table", rel, "GALFIT / statmorph summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True) and not res.get("compiled_galfit_binary_used"):
        ctx.progress(0.85, "plotting galaxy cutout & segmentation")
        try:
            _figure(res, ctx.out_dir / "morphology.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/morphology.png", "statmorph 2D morphology")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "engine": res["engine"],
        "statmorph_version": res.get("statmorph_version"),
        "compiled_galfit_binary_used": res["compiled_galfit_binary_used"],
        "sersic_n": res.get("sersic_n"),
        "gini": res.get("gini"),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with statmorph / GALFIT directly."""
    src = inspect.getsource(preflight_galfit) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight GALFIT / statmorph lab run directly.\n\n'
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
        "    print('engine =', res['engine'], 'sersic_n =', res.get('sersic_n'))\n"
    )
