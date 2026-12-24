"""Trident / yt lab adapter: synthetic CGM/IGM light-ray spectra and HDF5 dataset inspection.

`compute` is the whole science path and imports only stdlib, numpy, h5py, yt, and trident.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Load an optional HDF5 snapshot (or synthesize a 3D CGM halo), trace a yt ray, and run Trident."""
    import configparser
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import stat
    import tempfile
    import numpy as np

    try:
        import h5py
        import yt
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'yt' (or 'h5py'). Install the 'cgm' managed environment "
            "(or run: pip install yt h5py)."
        ) from exc

    if isinstance(inputs, (str, Path)):
        inputs_map = {"dataset": str(inputs)}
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

    def _confine_hdf5_path(raw_path, label="dataset", max_bytes=256 * 1024 * 1024):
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
            # Relative paths supplied directly must stay within the working directory.
            cwd_res = Path.cwd().resolve()
            try:
                rel_res = (cwd_res / p).resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} file not found or unreadable: {p}") from exc
            if not rel_res.is_relative_to(cwd_res):
                raise ValueError(f"{label} path {raw_str!r} escapes working directory")
            resolved = rel_res
        else:
            try:
                resolved = p.resolve(strict=True)
            except OSError as exc:
                raise FileNotFoundError(f"{label} file not found or unreadable: {p}") from exc

        if roots and not any(resolved.is_relative_to(r) for r in roots):
            raise ValueError(
                f"{label} path {p.name!r} is outside allowed input roots"
            )

        if p.is_symlink() and not roots:
            # Reject symlinks pointing outside the symlink's own parent tree when unconfined.
            parent_res = p.parent.resolve()
            if not resolved.is_relative_to(parent_res):
                raise ValueError(
                    f"{label} symlink {p.name!r} escapes its parent directory"
                )

        open_flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(resolved, open_flags)
        except OSError as exc:
            raise ValueError(f"{label} {p.name!r} could not be opened: {exc}") from exc
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file, not a directory or special file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty (0 bytes)")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        finally:
            os.close(fd)

        if resolved.suffix.lower() not in (".h5", ".hdf5"):
            raise ValueError(
                f"{label} {p.name!r} must have a .h5 or .hdf5 extension (got {resolved.suffix!r})"
            )

        with resolved.open("rb") as fh:
            if fh.read(8) != b"\x89HDF\r\n\x1a\n":
                raise ValueError(
                    f"{p.name} is not a valid HDF5 file (missing \\x89HDF magic bytes)"
                )

        try:
            with h5py.File(resolved, "r") as h5:
                if len(h5.keys()) == 0:
                    raise ValueError(f"{p.name} is an empty HDF5 file (zero top-level groups)")
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError(f"{p.name} could not be opened as an HDF5 file: {exc}") from exc

        return resolved

    def _has_valid_trident_config():
        candidates = [
            Path.cwd() / "config.tri",
            Path(os.path.expanduser("~")) / ".trident" / "config.tri",
        ]
        for cfg_path in candidates:
            if not cfg_path.is_file():
                continue
            cp = configparser.ConfigParser()
            try:
                cp.read(cfg_path)
                t_dir = os.path.abspath(os.path.expanduser(cp.get("Trident", "ion_table_dir")))
                t_file = cp.get("Trident", "ion_table_file")
                if os.path.isfile(os.path.join(t_dir, t_file)):
                    return True
            except Exception:
                continue
        return False

    # Trident imports parse_config() at module import time and prompts via input() or tries
    # to download an ion table if ~/.trident/config.tri is absent. Stage a temporary placeholder
    # config.tri in cwd only when no working config exists, then restore cwd immediately.
    using_placeholder_cfg = False
    quiet = io.StringIO()
    if _has_valid_trident_config():
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import trident
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'trident'. Install the 'cgm' managed environment "
                "(or run: pip install trident)."
            ) from exc
    else:
        using_placeholder_cfg = True
        old_cwd = os.getcwd()
        with tempfile.TemporaryDirectory(prefix="cgs-trident-cfg-") as cfg_tmp:
            (Path(cfg_tmp) / "placeholder_ion_table.h5").write_bytes(b"")
            cp = configparser.ConfigParser()
            cp.add_section("Trident")
            cp.set("Trident", "ion_table_dir", cfg_tmp)
            cp.set("Trident", "ion_table_file", "placeholder_ion_table.h5")
            with (Path(cfg_tmp) / "config.tri").open("w", encoding="utf-8") as fh:
                cp.write(fh)
            os.chdir(cfg_tmp)
            try:
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    import trident
            except ImportError as exc:
                raise ImportError(
                    "Missing upstream package 'trident'. Install the 'cgm' managed environment "
                    "(or run: pip install trident)."
                ) from exc
            finally:
                os.chdir(old_cwd)

    try:
        yt_version = meta.version("yt")
    except Exception:
        yt_version = str(getattr(yt, "__version__", "installed"))
    try:
        trident_version = meta.version("trident")
    except Exception:
        trident_version = str(getattr(trident, "__version__", "installed"))

    # f_osc and gamma_s (Morton 2003, ApJS 149, 205) stand on the lines Trident's own lines.txt lacks.
    ion_catalog = {
        "H I": {"field": "H_p0_number_density", "line": "H I 1216", "rest_wave_a": 1215.6701, "log_t_peak": 4.2, "sigma_log_t": 0.65, "solar_abund_dex": 0.0, "max_ion_frac": 0.25},
        "O VI": {"field": "O_p5_number_density", "line": "O VI 1032", "rest_wave_a": 1031.9261, "log_t_peak": 5.45, "sigma_log_t": 0.30, "solar_abund_dex": -3.31, "max_ion_frac": 0.22},
        "C IV": {"field": "C_p3_number_density", "line": "C IV 1548", "rest_wave_a": 1548.2049, "log_t_peak": 5.05, "sigma_log_t": 0.32, "solar_abund_dex": -3.57, "max_ion_frac": 0.28},
        "Mg II": {"field": "Mg_p1_number_density", "line": "Mg II 2796", "rest_wave_a": 2796.3543, "log_t_peak": 4.15, "sigma_log_t": 0.38, "solar_abund_dex": -4.40, "max_ion_frac": 0.45, "f_osc": 0.6155, "gamma_s": 2.625e8},
        "Si III": {"field": "Si_p2_number_density", "line": "Si III 1206", "rest_wave_a": 1206.500, "log_t_peak": 4.55, "sigma_log_t": 0.35, "solar_abund_dex": -4.49, "max_ion_frac": 0.35},
        "Si IV": {"field": "Si_p3_number_density", "line": "Si IV 1394", "rest_wave_a": 1393.7602, "log_t_peak": 4.85, "sigma_log_t": 0.32, "solar_abund_dex": -4.49, "max_ion_frac": 0.28, "f_osc": 0.513, "gamma_s": 8.81e8},
        "N V": {"field": "N_p4_number_density", "line": "N V 1239", "rest_wave_a": 1238.821, "log_t_peak": 5.25, "sigma_log_t": 0.30, "solar_abund_dex": -4.17, "max_ion_frac": 0.20},
        "Ne VIII": {"field": "Ne_p7_number_density", "line": "Ne VIII 770", "rest_wave_a": 770.409, "log_t_peak": 5.80, "sigma_log_t": 0.32, "solar_abund_dex": -4.07, "max_ion_frac": 0.18},
    }
    ion_lookup = {}
    for k in ion_catalog:
        ion_lookup[k.lower()] = k
        ion_lookup[k.lower().replace(" ", "")] = k
        ion_lookup[k.lower().replace(" ", "_")] = k

    instruments = {
        "COS-G130M": (0.015, 16.7),
        "COS-G160M": (0.018, 15.8),
        "HIRES": (0.025, 6.7),
        "UVES": (0.022, 6.0),
        "MUSE": (1.25, 100.0),
        "X-IFU": (0.015, 120.0),
    }

    raw_ions = str(opt.get("ions", "O VI, H I")).strip()
    ion_tokens = [tok.strip() for tok in raw_ions.split(",") if tok.strip()]
    if not ion_tokens:
        raise ValueError("ions must specify at least one ion (e.g., 'O VI, H I')")
    if len(ion_tokens) > 8:
        raise ValueError("ions accepts at most 8 transitions per run")
    resolved_ions = []
    for tok in ion_tokens:
        canon = ion_lookup.get(tok.lower().replace("_", " ")) or ion_lookup.get(tok.lower().replace(" ", ""))
        if canon is None:
            raise ValueError(
                f"Unsupported ion {tok!r}; expected one of {', '.join(ion_catalog.keys())}"
            )
        if canon not in resolved_ions:
            resolved_ions.append(canon)

    instrument = str(opt.get("instrument", "COS-G130M")).strip()
    if instrument not in instruments:
        raise ValueError(
            f"Unsupported instrument {instrument!r}; expected one of {', '.join(instruments.keys())}"
        )
    dlambda_a, lsf_fwhm_kms = instruments[instrument]

    redshift = float(opt.get("redshift", 0.2))
    snr = float(opt.get("snr", 20.0))
    impact_kpc = float(opt.get("impact_kpc", 45.0))
    box_kpc = float(opt.get("box_kpc", 300.0))
    log_nh = float(opt.get("log_nh_cm3", -3.5))
    log_t = float(opt.get("log_t_k", 5.5))
    z_solar = float(opt.get("metallicity_zsun", 0.3))
    seed = int(opt.get("seed", 42))

    if not math.isfinite(redshift) or redshift < 0.0 or redshift > 10.0:
        raise ValueError(f"redshift ({redshift}) must be finite and in [0, 10]")
    if not math.isfinite(snr) or snr < 1.0 or snr > 500.0:
        raise ValueError(f"snr ({snr}) must be finite and in [1, 500]")
    if not math.isfinite(impact_kpc) or impact_kpc < 0.0:
        raise ValueError(f"impact_kpc ({impact_kpc}) must be finite and >= 0")
    if not math.isfinite(box_kpc) or box_kpc <= 0.0:
        raise ValueError(f"box_kpc ({box_kpc}) must be finite and > 0")
    if not math.isfinite(log_nh) or not math.isfinite(log_t):
        raise ValueError("log_nh_cm3 and log_t_k must be finite")
    if not math.isfinite(z_solar) or z_solar <= 0.0:
        raise ValueError(f"metallicity_zsun ({z_solar}) must be finite and > 0")
    if seed < 0:
        raise ValueError(f"seed ({seed}) must be >= 0")

    # Resolve optional Cloudy ion table
    ion_table_path = None
    ion_table_raw = inputs_map.get("ion_table")
    if ion_table_raw is not None and str(ion_table_raw).strip():
        ion_table_path = str(_confine_hdf5_path(ion_table_raw, label="ion_table"))
    else:
        env_tbl = os.environ.get("TRIDENT_ION_TABLE", "").strip()
        if env_tbl:
            ion_table_path = str(_confine_hdf5_path(env_tbl, label="TRIDENT_ION_TABLE"))
        elif not using_placeholder_cfg:
            cfg_tbl = getattr(getattr(trident, "config", None), "ion_table_filepath", None)
            if cfg_tbl and os.path.isfile(cfg_tbl):
                try:
                    with open(cfg_tbl, "rb") as fh:
                        if fh.read(8) == b"\x89HDF\r\n\x1a\n":
                            ion_table_path = str(Path(cfg_tbl).resolve())
                except OSError:
                    ion_table_path = None

    yt.set_log_level(50)
    np.random.seed(seed)

    dataset_raw = inputs_map.get("dataset")
    warnings = []
    if dataset_raw is not None and str(dataset_raw).strip():
        ds_path = _confine_hdf5_path(dataset_raw, label="dataset")
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                ds = yt.load(str(ds_path))
        except Exception as exc:
            raise ValueError(f"yt.load failed for HDF5 file {ds_path.name!r}: {exc}") from exc

        try:
            d_left = np.asarray(ds.domain_left_edge.to("kpc").value, dtype=float)
            d_right = np.asarray(ds.domain_right_edge.to("kpc").value, dtype=float)
            d_width = np.asarray(ds.domain_width.to("kpc").value, dtype=float)
        except Exception as exc:
            raise ValueError(
                f"yt dataset {ds_path.name!r} lacks valid 3D spatial domain bounds: {exc}"
            ) from exc

        if d_left.size != 3 or d_right.size != 3 or not (np.all(np.isfinite(d_width)) and np.all(d_width > 0.0)):
            raise ValueError(f"yt dataset {ds_path.name!r} has invalid or zero-width domain bounds")

        all_fields = set(getattr(ds, "derived_field_list", [])) | set(getattr(ds, "field_list", []))
        if ("gas", "density") not in all_fields:
            avail_preview = sorted(f"{ft}.{fn}" for ft, fn in list(all_fields)[:12])
            raise ValueError(
                f"yt dataset {ds_path.name!r} ({type(ds).__name__}) lacks ('gas', 'density') field; "
                f"sample fields: {avail_preview}"
            )

        input_source = "uploaded_hdf5_dataset"
        dataset_name = ds_path.name
        ds_type = type(ds).__name__
        z_ds = fin(getattr(ds, "current_redshift", None))
        if z_ds is not None and z_ds >= 0.0:
            active_z = z_ds
            if abs(z_ds - redshift) > 1.0e-4:
                warnings.append(
                    f"Dataset current_redshift={z_ds:.4f} overrides requested redshift={redshift:.4f}"
                )
        else:
            active_z = redshift

        # Center ray through the gas centroid (if non-uniform particle distribution) + impact offset
        center_kpc = 0.5 * (d_left + d_right)
        try:
            ad = ds.all_data()
            gx = np.asarray(ad[("gas", "x")].to("kpc").value, dtype=float)
            gy = np.asarray(ad[("gas", "y")].to("kpc").value, dtype=float)
            gz = np.asarray(ad[("gas", "z")].to("kpc").value, dtype=float)
            if gx.size > 0 and np.all(np.isfinite(gx)):
                center_kpc = np.array([float(np.median(gx)), float(np.median(gy)), float(np.median(gz))])
        except Exception:
            pass

        half_y = 0.45 * float(d_width[1])
        b_eff = min(impact_kpc, half_y) if impact_kpc <= half_y else 0.0
        if impact_kpc > half_y and impact_kpc > 0.0:
            warnings.append(
                f"impact_kpc={impact_kpc:.1f} exceeds dataset half-width {half_y:.1f} kpc; centered sightline through gas centroid"
            )
        p0_kpc = np.array([float(d_left[0]) + 0.02 * float(d_width[0]), float(np.clip(center_kpc[1] + b_eff, d_left[1] + 1e-3 * d_width[1], d_right[1] - 1e-3 * d_width[1])), float(center_kpc[2])])
        p1_kpc = np.array([float(d_right[0]) - 0.02 * float(d_width[0]), p0_kpc[1], p0_kpc[2]])
        p0 = ds.arr(p0_kpc, "kpc")
        p1 = ds.arr(p1_kpc, "kpc")
        ray = ds.ray(p0, p1)
        if len(ray[("gas", "density")]) == 0 and b_eff > 0.0:
            p0_kpc[1] = float(center_kpc[1])
            p1_kpc[1] = float(center_kpc[1])
            p0 = ds.arr(p0_kpc, "kpc")
            p1 = ds.arr(p1_kpc, "kpc")
            ray = ds.ray(p0, p1)
    else:
        n_grid = 24
        grid = np.linspace(-0.5, 0.5, n_grid)
        xx, yy, zz = np.meshgrid(grid, grid, grid, indexing="ij")
        rr = np.sqrt(xx ** 2 + yy ** 2 + zz ** 2) + 0.05
        dens_3d = (10.0 ** log_nh) * 1.6726219e-24 / (rr ** 1.5)
        temp_3d = np.full_like(dens_3d, 10.0 ** log_t)
        vx_3d = 35.0e5 * (xx / np.maximum(rr, 0.05))
        zeros_3d = np.zeros_like(dens_3d)
        data = {
            "density": (dens_3d, "g/cm**3"),
            "temperature": (temp_3d, "K"),
            "metallicity": (np.full_like(dens_3d, z_solar), "Zsun"),
            "velocity_x": (vx_3d, "cm/s"),
            "velocity_y": (zeros_3d, "cm/s"),
            "velocity_z": (zeros_3d, "cm/s"),
        }
        n_h_3d = np.maximum(dens_3d / 1.6726219e-24, 1.0e-18)
        log_t_3d = np.log10(np.maximum(temp_3d, 10.0))
        for ion_name in resolved_ions:
            meta_ion = ion_catalog[ion_name]
            dt = (log_t_3d - meta_ion["log_t_peak"]) / meta_ion["sigma_log_t"]
            ion_f = meta_ion["max_ion_frac"] * np.exp(-0.5 * dt * dt)
            z_scale = 1.0 if ion_name == "H I" else z_solar
            n_ion = np.maximum(n_h_3d * (10.0 ** meta_ion["solar_abund_dex"]) * z_scale * ion_f, 1.0e-24)
            data[meta_ion["field"]] = (n_ion, "1/cm**3")

        bbox = np.array([[-0.5 * box_kpc, 0.5 * box_kpc]] * 3)
        ds = yt.load_uniform_grid(data, dens_3d.shape, length_unit="kpc", bbox=bbox)

        def _make_stream_alias(stream_key):
            def _alias_fn(field, data):
                return data[stream_key]
            return _alias_fn

        for ion_name in resolved_ions:
            f_name = ion_catalog[ion_name]["field"]
            if ("gas", f_name) not in ds.derived_field_list and ("stream", f_name) in ds.field_list:
                ds.add_field(
                    ("gas", f_name),
                    function=_make_stream_alias(("stream", f_name)),
                    sampling_type="cell",
                    units="cm**-3",
                )

        input_source = "yt_uniform_grid"
        dataset_name = "synthetic_cgm_grid"
        ds_type = type(ds).__name__
        active_z = redshift

        b_eff = min(impact_kpc, 0.45 * box_kpc)
        if impact_kpc > 0.45 * box_kpc:
            warnings.append(
                f"impact_kpc={impact_kpc:.1f} clamped to {b_eff:.1f} kpc inside synthetic box"
            )
        p0 = ds.arr([-0.48 * box_kpc, b_eff, 0.0], "kpc")
        p1 = ds.arr([0.48 * box_kpc, b_eff, 0.0], "kpc")
        ray = ds.ray(p0, p1)

    ray_dens = np.asarray(ray[("gas", "density")].to("g/cm**3").value, dtype=float)
    if ray_dens.size == 0:
        raise ValueError(
            f"yt sightline ray intersected zero gas elements in {dataset_name!r}"
        )

    ray_len_cm = float(np.linalg.norm((ray.end_point - ray.start_point).to("cm").value))
    ray_len_kpc = float(np.linalg.norm((ray.end_point - ray.start_point).to("kpc").value))
    if ("gas", "dl") in ds.derived_field_list:
        dl_cm = np.asarray(ray[("gas", "dl")].to("cm").value, dtype=float)
    else:
        dl_cm = np.asarray(ray["dts"], dtype=float) * ray_len_cm

    if ("gas", "temperature") in ds.derived_field_list:
        ray_temp = np.asarray(ray[("gas", "temperature")].to("K").value, dtype=float)
    else:
        ray_temp = np.full_like(ray_dens, 10.0 ** log_t)
        warnings.append(
            f"Dataset {dataset_name!r} lacks ('gas', 'temperature'); substituted uniform fallback T=10^{log_t:.2f} K"
        )

    mh_g = 1.67262192369e-24
    ray_nh = np.maximum(ray_dens / mh_g, 1.0e-20)
    col_arr = ray_nh * np.maximum(dl_cm, 0.0)
    finite_col = col_arr[np.isfinite(col_arr)]
    h_col_dens = float(np.sum(finite_col)) if finite_col.size else None
    log10_h_col = fin(math.log10(h_col_dens)) if (h_col_dens is not None and h_col_dens > 0.0) else None
    finite_temp = ray_temp[np.isfinite(ray_temp) & (ray_temp > 0.0)]
    mean_temp_k = fin(float(np.mean(finite_temp))) if finite_temp.size else None

    try:
        ray_t = np.asarray(ray["t"], dtype=float)
    except Exception:
        ray_t = np.linspace(0.0, 1.0, ray_dens.size)

    order = np.argsort(ray_t) if ray_t.size == ray_dens.size else np.arange(ray_dens.size)
    step = max(1, order.size // 128)
    ray_samples = []
    for idx in order[::step]:
        frac = float(ray_t[idx]) if idx < ray_t.size else 0.5
        ray_samples.append({
            "l_kpc": fin(round((frac - 0.5) * ray_len_kpc, 3)),
            "log_nh_cm3": fin(round(math.log10(max(float(ray_nh[idx]), 1e-20)), 4)),
            "log_t_k": fin(round(math.log10(max(float(ray_temp[idx]), 10.0)), 4)),
        })

    # Ensure velocity fields exist for trident.make_simple_ray on static snapshots
    if input_source == "uploaded_hdf5_dataset":
        def _zero_vel(field, data):
            return data.ds.arr(np.zeros_like(data[("gas", "density")].value), "cm/s")

        missing_vel = []
        for v_comp in ("velocity_x", "velocity_y", "velocity_z"):
            if ("gas", v_comp) not in ds.derived_field_list and ("gas", v_comp) not in ds.field_list:
                ds.add_field(("gas", v_comp), function=_zero_vel, sampling_type="local", units="cm/s")
                missing_vel.append(v_comp)
        if missing_vel:
            warnings.append(
                f"Dataset {dataset_name!r} lacks {missing_vel}; injected zero-velocity fields (no peculiar-velocity line broadening)"
            )

    # Add Trident ion fields from ion_table if needed
    missing_ions = [
        ion_name
        for ion_name in resolved_ions
        if ("gas", ion_catalog[ion_name]["field"]) not in ds.derived_field_list
        and ("gas", ion_catalog[ion_name]["field"]) not in ds.field_list
    ]
    if missing_ions and ion_table_path is not None:
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                trident.add_ion_fields(ds, ions=missing_ions, ionization_table=ion_table_path, ftype="gas")
        except Exception as exc:
            warnings.append(f"trident.add_ion_fields failed: {exc}")

    available_ions = [
        ion_name
        for ion_name in resolved_ions
        if ("gas", ion_catalog[ion_name]["field"]) in ds.derived_field_list
        or ("gas", ion_catalog[ion_name]["field"]) in ds.field_list
    ]

    trident_executed = False
    line_measurements = []
    spectrum_data = None
    primary_ion = resolved_ions[0]
    primary_meta = ion_catalog[primary_ion]

    if available_ions:
        c_kms = 299792.458
        primary_ion = available_ions[0]
        primary_meta = ion_catalog[primary_ion]
        rest_wave = float(primary_meta["rest_wave_a"])
        obs_wave = rest_wave * (1.0 + active_z)
        w_lo = max(1.0, obs_wave * (1.0 - 450.0 / c_kms))
        w_hi = obs_wave * (1.0 + 450.0 / c_kms)
        span_a = max(1.0e-4, w_hi - w_lo)
        eff_dlambda = max(min(dlambda_a, span_a / 80.0), span_a / 500.0)
        if abs(eff_dlambda - dlambda_a) / max(dlambda_a, 1.0e-9) > 0.05:
            warnings.append(
                f"Instrument {instrument} nominal pixel width dlambda={dlambda_a:.4g} A adjusted to {eff_dlambda:.4g} A to span the +/-450 km/s window"
            )
        if instrument == "X-IFU" and rest_wave > 100.0:
            warnings.append(
                f"Instrument X-IFU is an X-ray microcalorimeter; applying its 120 km/s LSF to UV/optical transition {primary_meta['line']} ({rest_wave:.1f} A) is illustrative only"
            )
        if w_hi <= w_lo + 4.0 * eff_dlambda:
            w_hi = w_lo + 20.0 * eff_dlambda

        req_fields = [("gas", "density"), ("gas", "temperature")] + [
            ("gas", ion_catalog[ion_name]["field"]) for ion_name in available_ions
        ]
        try:
            with tempfile.TemporaryDirectory(prefix="cgs-trident-ray-") as tmp_dir:
                ray_h5 = str(Path(tmp_dir) / "trident_ray.h5")
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    tray = trident.make_simple_ray(
                        ds,
                        start_position=p0,
                        end_position=p1,
                        data_filename=ray_h5,
                        fields=req_fields,
                        ftype="gas",
                        redshift=active_z,
                    )
                    ldb = trident.LineDatabase("lines.txt")
                    # Trident deposits nothing, and says nothing, for a line its list lacks.
                    element, stage, label_wave = primary_meta["line"].split()
                    if not ldb.select_lines(element, stage, label_wave):
                        if "f_osc" not in primary_meta:
                            raise ValueError(f"Trident's line list has no {primary_meta['line']}")
                        ldb.add_line(
                            element, stage, rest_wave, primary_meta["gamma_s"], primary_meta["f_osc"], identifier=primary_meta["line"]
                        )
                    sg = trident.SpectrumGenerator(
                        lambda_min=w_lo,
                        lambda_max=w_hi,
                        dlambda=eff_dlambda,
                        line_database=ldb,
                    )
                    sg.make_spectrum(tray, lines=[primary_meta["line"]], ly_continuum=False)
                    sigma_pix = max(1, int(round((obs_wave * lsf_fwhm_kms / c_kms) / (2.354820045 * eff_dlambda))))
                    # Pad continuum with 1.0 before apply_lsf so astropy.convolution.convolve's
                    # default zero-fill boundary does not depress edges or create spurious EW.
                    pad_pix = max(32, 6 * sigma_pix)
                    sg.flux_field = np.pad(
                        np.asarray(sg.flux_field, dtype=float),
                        pad_pix,
                        mode="constant",
                        constant_values=1.0,
                    )
                    sg.apply_lsf(function="gaussian", width=sigma_pix)
                    sg.flux_field = np.asarray(sg.flux_field, dtype=float)[pad_pix:-pad_pix]
                    flux_conv = np.asarray(sg.flux_field, dtype=float).copy()
                    try:
                        sg.add_gaussian_noise(snr, seed=seed)
                    except TypeError:
                        sg.add_gaussian_noise(snr)
                    wave_arr = np.asarray(sg.lambda_field, dtype=float)
                    flux_noisy = np.asarray(sg.flux_field, dtype=float)
                    tau_arr = np.asarray(sg.tau_field, dtype=float)

                # Column densities along the ray for all available ions
                try:
                    tray_dl = np.asarray(tray.r[("gas", "dl")].to("cm").value, dtype=float)
                except Exception:
                    tray_dl = dl_cm

                for ion_name in available_ions:
                    m_ion = ion_catalog[ion_name]
                    f_ion = ("gas", m_ion["field"])
                    try:
                        n_ion_arr = np.asarray(tray.r[f_ion].to("1/cm**3").value, dtype=float)
                        col_ion = float(np.nansum(np.maximum(n_ion_arr, 0.0) * np.maximum(tray_dl[:n_ion_arr.size], 0.0)))
                    except Exception:
                        n_ion_arr = np.asarray(ray[f_ion].to("1/cm**3").value, dtype=float)
                        col_ion = float(np.nansum(np.maximum(n_ion_arr, 0.0) * np.maximum(dl_cm[:n_ion_arr.size], 0.0)))
                    log_n_ion = fin(math.log10(col_ion)) if col_ion > 0.0 else None

                    if ion_name == primary_ion:
                        vel_arr = c_kms * (wave_arr - obs_wave) / obs_wave
                        f_clean = np.where(np.isfinite(flux_conv), np.clip(flux_conv, 0.0, 1.0), 1.0)
                        trapz_fn = getattr(np, "trapezoid", None) or getattr(np, "trapz")
                        max_tau = fin(float(np.max(tau_arr[np.isfinite(tau_arr)]))) if np.any(np.isfinite(tau_arr)) else 0.0
                        if max_tau is not None and max_tau <= 0.0:
                            ew_rest_ma = 0.0
                        else:
                            ew_raw = float(trapz_fn(np.maximum(0.0, 1.0 - f_clean), wave_arr)) / (1.0 + active_z) * 1000.0
                            ew_rest_ma = fin(0.0 if ew_raw < 1.0e-10 else ew_raw)
                        spectrum_data = {
                            "ion": primary_ion,
                            "trident_line": primary_meta["line"],
                            "rest_wave_a": fin(rest_wave),
                            "obs_wave_a": fin(round(obs_wave, 4)),
                            "instrument": instrument,
                            "lsf_fwhm_kms": fin(lsf_fwhm_kms),
                            "lsf_sigma_bins": sigma_pix,
                            "snr": fin(snr),
                            "ew_rest_ma": fin(round(ew_rest_ma, 3)) if ew_rest_ma is not None else None,
                            "max_tau": fin(round(max_tau, 5)) if max_tau is not None else None,
                            "n_pixels": int(wave_arr.size),
                            "velocity_kms": [fin(round(float(v), 2)) for v in vel_arr],
                            "wavelength_a": [fin(round(float(w), 4)) for w in wave_arr],
                            "flux_convolved": [fin(round(float(f), 5)) for f in f_clean],
                            "flux_noisy": [fin(round(float(f), 5)) for f in np.where(np.isfinite(flux_noisy), flux_noisy, 1.0)],
                            "tau": [fin(round(float(t), 5)) for t in np.where(np.isfinite(tau_arr), tau_arr, 0.0)],
                        }
                        line_measurements.append({
                            "ion": ion_name,
                            "line": m_ion["line"],
                            "rest_wave_a": m_ion["rest_wave_a"],
                            "log10_col_dens_cm2": fin(round(log_n_ion, 4)) if log_n_ion is not None else None,
                            "ew_rest_ma": spectrum_data["ew_rest_ma"],
                            "max_tau": spectrum_data["max_tau"],
                        })
                    else:
                        line_measurements.append({
                            "ion": ion_name,
                            "line": m_ion["line"],
                            "rest_wave_a": m_ion["rest_wave_a"],
                            "log10_col_dens_cm2": fin(round(log_n_ion, 4)) if log_n_ion is not None else None,
                            "ew_rest_ma": None,
                            "max_tau": None,
                        })
                trident_executed = True
        except Exception as exc:
            warnings.append(f"Trident spectrum synthesis skipped ({exc}); yt ray extraction succeeded.")
    else:
        warnings.append(
            f"Dataset {dataset_name!r} lacks ion density fields for {resolved_ions} and no Trident "
            "Cloudy ionization table was configured (supply 'ion_table' or set TRIDENT_ION_TABLE); "
            "executed yt ray extraction only."
        )

    engine_name = "yt+trident" if trident_executed else "yt"
    log(
        f"{engine_name} (yt={yt_version}, trident={trident_version}): source={input_source}, "
        f"z={active_z:.3f}, ray_cells={int(ray_dens.size)}, trident_executed={trident_executed}"
    )

    if _plot_data is not None:
        _plot_data["ray_samples"] = ray_samples
        _plot_data["spectrum"] = spectrum_data
        _plot_data["dataset_name"] = dataset_name
        _plot_data["instrument"] = instrument

    return {
        "engine": engine_name,
        "yt_version": yt_version,
        "trident_version": trident_version,
        "trident_executed": trident_executed,
        "input_source": input_source,
        "dataset_name": dataset_name,
        "dataset_type": ds_type,
        "ion_table_used": Path(ion_table_path).name if ion_table_path else None,
        "ions_requested": resolved_ions,
        "ions_synthesized": available_ions,
        "instrument": instrument,
        "redshift": fin(active_z),
        "impact_kpc": fin(impact_kpc),
        "ray_n_cells": int(ray_dens.size),
        "ray_length_kpc": fin(round(ray_len_kpc, 3)),
        "mean_temperature_k": fin(round(mean_temp_k, 2)) if mean_temp_k is not None else None,
        "log10_h_col_dens_cm2": fin(round(log10_h_col, 4)) if log10_h_col is not None else None,
        "warnings": warnings,
        "lines": line_measurements,
        "ray_samples": ray_samples,
        "spectrum": spectrum_data,
    }


def _figure(res, png_path, plot_data=None):
    """Plot yt sightline gas profile (log n_H, log T) and Trident synthetic absorption spectrum."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src = plot_data if plot_data is not None else res
    ray_pts = src.get("ray_samples") or []
    spec = src.get("spectrum")

    fig, (ax_ray, ax_spec) = plt.subplots(2, 1, figsize=(7.6, 5.8), dpi=120)

    if ray_pts:
        lk = [p["l_kpc"] for p in ray_pts]
        nh = [p["log_nh_cm3"] for p in ray_pts]
        tk = [p["log_t_k"] for p in ray_pts]
        ax_ray.plot(lk, nh, color="#1f4e78", lw=1.6, label=r"$\log_{10}(n_{\rm H}/\mathrm{cm}^{-3})$")
        ax_ray.set_ylabel(r"$\log_{10}(n_{\rm H}/\mathrm{cm}^{-3})$", color="#1f4e78")
        ax_t = ax_ray.twinx()
        ax_t.plot(lk, tk, color="#d95f02", lw=1.3, ls="--", label=r"$\log_{10}(T/\mathrm{K})$")
        ax_t.set_ylabel(r"$\log_{10}(T/\mathrm{K})$", color="#d95f02")
    else:
        ax_ray.text(0.5, 0.5, "No ray samples", ha="center", va="center")
    ax_ray.set_xlabel("Sightline coordinate l (kpc)")
    ax_ray.set_title(f"yt Light Ray ({res['dataset_name']}, z={res['redshift']:.2f})")

    if spec and spec.get("velocity_kms"):
        vel = spec["velocity_kms"]
        ax_spec.step(vel, spec["flux_noisy"], where="mid", color="#444444", lw=0.9, alpha=0.8, label="Noisy flux")
        ax_spec.plot(vel, spec["flux_convolved"], color="#1f4e78", lw=1.6, label=f"LSF ({res['instrument']})")
        ax_spec.axhline(1.0, color="#888888", ls=":", lw=0.8)
        ax_spec.set_ylim(-0.05, 1.25)
        ax_spec.set_title(
            f"Trident {spec['trident_line']} (EW={spec['ew_rest_ma']} mA, S/N={spec['snr']})"
        )
        ax_spec.legend(frameon=False, fontsize=8)
    else:
        ax_spec.text(
            0.5,
            0.5,
            "Trident spectrum skipped (no ion table / ion field)",
            ha="center",
            va="center",
        )
        ax_spec.set_title("Trident Synthetic Absorption Spectrum")
    ax_spec.set_xlabel("Velocity (km/s)")
    ax_spec.set_ylabel("Normalized flux")

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def synthesize(ctx, inputs, options):
    ctx.progress(None, "running yt ray extraction and Trident spectrum synthesis")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    pkg = "trident" if res["trident_executed"] else "yt"
    ver = res["trident_version"] if res["trident_executed"] else res["yt_version"]
    ctx.engine("sightline ray & absorption spectrum", pkg, ver, module=pkg)
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    spec = res.get("spectrum") or {}
    sum_rows = [
        ["Engine", res["engine"], ""],
        ["Dataset source", res["input_source"], ""],
        ["Dataset type", res["dataset_type"], ""],
        ["Redshift z", res["redshift"], ""],
        ["Ray cells", res["ray_n_cells"], ""],
        ["Ray length", res["ray_length_kpc"], "kpc"],
        ["log10 N(H)", res["log10_h_col_dens_cm2"], "cm^-2"],
        ["Mean T", res["mean_temperature_k"], "K"],
        ["Primary transition", spec.get("trident_line"), ""],
        ["Rest EW", spec.get("ew_rest_ma"), "mA"],
        ["Peak tau", spec.get("max_tau"), ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "Trident / yt sightline summary")

    line_cols = [
        {"id": "ion", "label": "Ion"},
        {"id": "line", "label": "Transition"},
        {"id": "rest_wave_a", "label": "$\\lambda_0$", "unit": "A"},
        {"id": "log10_col_dens_cm2", "label": "$\\log_{10} N$", "unit": "cm^-2"},
        {"id": "ew_rest_ma", "label": "Rest EW", "unit": "mA"},
        {"id": "max_tau", "label": "$\\tau_{\\max}$"},
    ]
    rel = ctx.write_json(
        "lines.json",
        _table(line_cols, [[r[c["id"]] for c in line_cols] for r in res["lines"]]),
    )
    ctx.artifact("table", rel, "Trident ion column densities & EWs")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.88, "plotting ray profile and spectrum")
        try:
            _figure(res, ctx.out_dir / "spectrum.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/spectrum.png", "Trident / yt sightline & spectrum")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "engine": res["engine"],
        "yt_version": res["yt_version"],
        "trident_version": res["trident_version"],
        "trident_executed": res["trident_executed"],
        "ray_n_cells": res["ray_n_cells"],
        "log10_h_col_dens_cm2": res["log10_h_col_dens_cm2"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with yt & trident directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight Trident / yt lab run with yt and trident directly.\n\n'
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
        "    print('engine =', res['engine'], 'ray_n_cells =', res['ray_n_cells'])\n"
    )
