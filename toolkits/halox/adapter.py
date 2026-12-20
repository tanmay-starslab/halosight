"""halox lab adapter: JAX-differentiable Tinker+08 HMF, sigma(M), Tinker+10 bias, and c(M,z).

`compute` is the whole science path and imports only stdlib, numpy, jax, jax_cosmo, and halox.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Evaluate Tinker+08 HMF, sigma(M), Tinker+10 bias, Duffy+08 c(M,z), and JAX autodiff."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import numpy as np

    mdef = str(opt.get("mdef", "200m")).strip().lower()
    if mdef not in ("200m", "200c", "500c", "vir"):
        raise ValueError(f"Unsupported mdef {mdef!r}; expected 200m, 200c, 500c, or vir")

    mass_unit = str(opt.get("mass_unit", "msun")).strip().lower()
    if mass_unit not in ("msun", "msun_h"):
        raise ValueError(f"Unsupported mass_unit {mass_unit!r}; expected 'msun' or 'msun_h'")

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    redshift = float(opt.get("redshift", 0.0))
    log10_m_min = float(opt.get("log10_m_min", 10.0))
    log10_m_max = float(opt.get("log10_m_max", 15.2))
    n_mass_bins = int(opt.get("n_mass_bins", 32))
    compute_autodiff = bool(opt.get("compute_autodiff", True))
    omega_m = float(opt.get("omega_m", 0.3153))
    omega_b = float(opt.get("omega_b", 0.0493))
    h = float(opt.get("h", 0.6736))
    sigma8 = float(opt.get("sigma8", 0.8111))
    n_s = float(opt.get("n_s", 0.9649))

    for pname, val in (
        ("redshift", redshift),
        ("log10_m_min", log10_m_min),
        ("log10_m_max", log10_m_max),
        ("omega_m", omega_m),
        ("omega_b", omega_b),
        ("h", h),
        ("sigma8", sigma8),
        ("n_s", n_s),
    ):
        if not math.isfinite(val):
            raise ValueError(f"halox parameter {pname!r} must be finite")

    if not (0.0 <= redshift <= 10.0):
        raise ValueError("redshift must be in [0.0, 10.0]")
    if not (6.0 <= log10_m_min <= 15.0):
        raise ValueError("log10_m_min must be in [6.0, 15.0]")
    if not (10.0 <= log10_m_max <= 17.0):
        raise ValueError("log10_m_max must be in [10.0, 17.0]")
    if log10_m_max - log10_m_min < 0.2:
        raise ValueError("log10_m_max must exceed log10_m_min by at least 0.2 dex")
    if not (8 <= n_mass_bins <= 120):
        raise ValueError("n_mass_bins must be in [8, 120]")
    if not (0.08 <= omega_m <= 0.95):
        raise ValueError("omega_m must be in [0.08, 0.95]")
    if not (0.005 <= omega_b <= 0.25) or omega_b >= omega_m:
        raise ValueError("omega_b must be in [0.005, 0.25] and strictly less than omega_m")
    if not (0.45 <= h <= 0.95):
        raise ValueError("h must be in [0.45, 0.95]")
    if not (0.4 <= sigma8 <= 1.3):
        raise ValueError("sigma8 must be in [0.4, 1.3]")
    if not (0.8 <= n_s <= 1.15):
        raise ValueError("n_s must be in [0.8, 1.15]")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import halox
            import jax
            import jax.numpy as jnp
    except ImportError as exc:
        raise ImportError(
            "needs halox (or 'jax'), not installed. Install the 'jax' managed "
            "environment (or run: pip install halox jax jax-cosmo)."
        ) from exc

    try:
        import halox.hmf as hmf_mod
    except ImportError:
        hmf_mod = getattr(halox, "hmf", None)
    try:
        import halox.lss as lss_mod
    except ImportError:
        lss_mod = getattr(halox, "lss", None)
    try:
        import halox.bias as bias_mod
    except ImportError:
        bias_mod = getattr(halox, "bias", None)
    try:
        import halox.cm as cm_mod
    except ImportError:
        cm_mod = getattr(halox, "cm", None)
    try:
        import halox.cosmology as cosmo_mod
    except ImportError:
        cosmo_mod = getattr(halox, "cosmology", None)
    try:
        import jax_cosmo as jc
    except ImportError:
        jc = None

    tinker_fn = getattr(hmf_mod, "tinker08_mass_function", None) if hmf_mod is not None else None
    if not callable(tinker_fn):
        raise ImportError(
            "needs halox>=2.1.1 ('halox.hmf.tinker08_mass_function' unavailable), not installed "
            "or incomplete. Install halox>=2.1.1 in the 'jax' environment."
        )

    try:
        halox_version = meta.version("halox")
    except Exception:
        halox_version = str(getattr(halox, "__version__", "installed"))
    try:
        jax_version = meta.version("jax")
    except Exception:
        jax_version = str(getattr(jax, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"halo_catalog": str(inputs)}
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

    def _parse_halo_catalog(raw_text):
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
            if not parts:
                continue
            if header is None:
                try:
                    float(parts[0])
                    raise ValueError("Halo catalog must begin with a header row (e.g. halo_id, log10_mass, z)")
                except ValueError as exc:
                    if "Halo catalog must begin" in str(exc):
                        raise
                header = [_norm(c) for c in parts]
                continue
            if len(parts) != len(header):
                raise ValueError(f"Halo catalog row {line_no} has {len(parts)} columns, expected {len(header)}")
            rmap = dict(zip(header, parts))
            mk = next((k for k in ("log10_mass", "log_mass", "logm", "m_halo_msun", "mass") if k in rmap), None)
            if mk is None:
                raise ValueError(f"Halo catalog header {header} must contain log10_mass or m_halo_msun")
            zk = next((k for k in ("z", "redshift") if k in rmap), None)
            ik = next((k for k in ("halo_id", "id", "name") if k in rmap), None)
            m_val = float(rmap[mk])
            if not math.isfinite(m_val):
                raise ValueError(f"Halo catalog row {line_no} mass is non-finite")
            if mk in ("m_halo_msun", "mass") and m_val > 100.0:
                m_val = math.log10(m_val)
            if not (6.0 <= m_val <= 18.0):
                raise ValueError(f"Halo catalog row {line_no} log10(mass)={m_val} outside [6, 18]")
            z_val = float(rmap[zk]) if zk is not None else redshift
            if not (math.isfinite(z_val) and 0.0 <= z_val <= 10.0):
                raise ValueError(f"Halo catalog row {line_no} redshift={z_val} outside [0, 10]")
            rows.append({
                "halo_id": rmap[ik] if ik else f"halo_{len(rows) + 1}",
                "log10_mass": round(m_val, 4),
                "z": round(z_val, 4),
            })
            if len(rows) >= 250:
                break
        if not rows:
            raise ValueError("Halo catalog contains zero valid rows")
        return rows

    def _make_cosmo(s8_val, om_val):
        if jc is not None and hasattr(jc, "Cosmology"):
            return jc.Cosmology(
                Omega_c=om_val - omega_b,
                Omega_b=omega_b,
                Omega_k=0.0,
                h=h,
                n_s=n_s,
                sigma8=s8_val,
                w0=-1.0,
                wa=0.0,
            )
        p18 = getattr(cosmo_mod, "Planck18", None) if cosmo_mod is not None else None
        return p18() if callable(p18) else p18

    cosmo0 = _make_cosmo(sigma8, omega_m)
    if cosmo0 is None:
        raise ImportError(
            "Could not construct cosmology for halox (neither jax_cosmo.Cosmology nor halox.cosmology.Planck18 is available)."
        )

    sigma_fn = getattr(lss_mod, "sigma_M", None) if lss_mod is not None else None
    m_to_c_fn = getattr(lss_mod, "overdensity_m_to_c", None) if lss_mod is not None else None
    bias_fn = getattr(bias_mod, "tinker10_bias", None) if bias_mod is not None else None
    duffy_cls = getattr(cm_mod, "duffy08", None) if cm_mod is not None else None

    def _delta_c_at_z(z_val, cosmo_obj):
        if mdef == "200c":
            return 200.0
        if mdef == "500c":
            return 500.0
        if mdef == "vir":
            a_val = 1.0 / (1.0 + z_val)
            if jc is not None and hasattr(jc, "background") and hasattr(jc.background, "Omega_m_a"):
                om_z = float(jc.background.Omega_m_a(cosmo_obj, a_val))
            else:
                ez2 = omega_m * (1.0 + z_val) ** 3 + (1.0 - omega_m)
                om_z = omega_m * (1.0 + z_val) ** 3 / ez2
            x_bn = om_z - 1.0
            return float(18.0 * (math.pi ** 2) + 82.0 * x_bn - 39.0 * (x_bn ** 2))
        if callable(m_to_c_fn):
            return float(m_to_c_fn(200.0, z_val, cosmo_obj))
        ez2 = omega_m * (1.0 + z_val) ** 3 + (1.0 - omega_m)
        om_z = omega_m * (1.0 + z_val) ** 3 / ez2
        return 200.0 * om_z

    delta_c = _delta_c_at_z(redshift, cosmo0)
    log10_m_grid = np.linspace(log10_m_min, log10_m_max, n_mass_bins)
    if mass_unit == "msun_h":
        log10_m_h = log10_m_grid
        log10_m_msun = log10_m_grid - math.log10(h)
    else:
        log10_m_msun = log10_m_grid
        log10_m_h = log10_m_grid + math.log10(h)
    m_h = 10.0 ** log10_m_h
    m_msun_arr = m_h / h

    log(f"Running halox {halox_version} (JAX {jax_version}, z={redshift}, mdef={mdef}, delta_c={delta_c:.2f})")

    dn_dlnm_h3 = None
    sigma_arr = None
    bias_arr = None
    jac_s8_arr = None
    jac_om_arr = None
    autodiff_computed = False

    if compute_autodiff and jc is not None and callable(sigma_fn) and callable(bias_fn):
        try:
            m_h_j = jnp.asarray(m_h)
            n_k_int = 256

            @jax.jit
            def _eval_jitted(m_arr_j, s8_v, om_v):
                c0 = _make_cosmo(s8_v, om_v)
                dn = tinker_fn(m_arr_j, redshift, c0, delta_c=delta_c, n_k_int=n_k_int)
                sig = sigma_fn(m_arr_j, redshift, c0, n_k_int=n_k_int)
                b_val = bias_fn(m_arr_j, redshift, c0, delta_c=delta_c, n_k_int=n_k_int)

                def _log_hmf(s8_ad, om_ad):
                    c_ad = _make_cosmo(s8_ad, om_ad)
                    return jnp.log(
                        jnp.maximum(
                            tinker_fn(m_arr_j, redshift, c_ad, delta_c=delta_c, n_k_int=n_k_int),
                            1.0e-35,
                        )
                    )

                js8, jom = jax.jacfwd(_log_hmf, argnums=(0, 1))(s8_v, om_v)
                return dn, sig, b_val, js8, jom

            dn_j, sig_j, b_j, js8_j, jom_j = _eval_jitted(m_h_j, sigma8, omega_m)
            dn_dlnm_h3 = np.asarray(jax.device_get(dn_j), dtype=float)
            sigma_arr = np.asarray(jax.device_get(sig_j), dtype=float)
            bias_arr = np.asarray(jax.device_get(b_j), dtype=float)
            jac_s8_arr = np.asarray(jax.device_get(js8_j), dtype=float)
            jac_om_arr = np.asarray(jax.device_get(jom_j), dtype=float)
            autodiff_computed = True
        except Exception as exc:
            log(f"halox JAX autodiff fallback to direct evaluation: {exc}")
            dn_dlnm_h3 = None

    if dn_dlnm_h3 is None:
        try:
            dn_dlnm_h3 = np.asarray(tinker_fn(m_h, redshift, cosmo0, delta_c=delta_c), dtype=float)
        except TypeError:
            dn_dlnm_h3 = np.asarray(tinker_fn(m_h, redshift, cosmo0), dtype=float)
        if callable(sigma_fn):
            sigma_arr = np.asarray(sigma_fn(m_h, redshift, cosmo0), dtype=float)
        if callable(bias_fn):
            try:
                bias_arr = np.asarray(bias_fn(m_h, redshift, cosmo0, delta_c=delta_c), dtype=float)
            except TypeError:
                bias_arr = np.asarray(bias_fn(m_h, redshift, cosmo0), dtype=float)

    if not np.all(np.isfinite(dn_dlnm_h3)):
        raise ValueError("Non-finite HMF returned by halox.hmf.tinker08_mass_function")

    c200_arr = np.asarray(duffy_cls()(m_msun_arr, redshift), dtype=float) if callable(duffy_cls) else None

    dn_dlog10m = dn_dlnm_h3 * math.log(10.0) * (h ** 3)
    hmf_curve = []
    for i in range(n_mass_bins):
        sig_v = float(sigma_arr[i]) if sigma_arr is not None and math.isfinite(float(sigma_arr[i])) else None
        nu_v = round(1.686 / max(sig_v, 1.0e-12), 5) if sig_v is not None else None
        b_v = round(float(bias_arr[i]), 4) if bias_arr is not None and math.isfinite(float(bias_arr[i])) else None
        c_v = round(float(c200_arr[i]), 3) if c200_arr is not None and math.isfinite(float(c200_arr[i])) else None
        row = {
            "log10_m_msun": round(float(log10_m_msun[i]), 4),
            "log10_m_msun_h": round(float(log10_m_h[i]), 4),
            "dn_dlog10m_mpc3": float(f"{max(float(dn_dlog10m[i]), 1.0e-30):.5e}"),
            "dn_dlnm_h3_mpc3": float(f"{max(float(dn_dlnm_h3[i]), 1.0e-30):.5e}"),
            "sigma_m": round(sig_v, 5) if sig_v is not None else None,
            "nu": nu_v,
            "bias": b_v,
            "c_200": c_v,
            "dln_hmf_dsigma8": (
                round(float(jac_s8_arr[i]), 5)
                if jac_s8_arr is not None and math.isfinite(float(jac_s8_arr[i]))
                else None
            ),
            "dln_hmf_domega_m": (
                round(float(jac_om_arr[i]), 5)
                if jac_om_arr is not None and math.isfinite(float(jac_om_arr[i]))
                else None
            ),
        }
        hmf_curve.append(row)

    catalog_results = []
    catalog_source = None
    cat_raw = inputs_map.get("halo_catalog")
    if cat_raw is not None and str(cat_raw).strip():
        cat_name, cat_bytes = _read_confined_bytes(
            cat_raw, {".csv", ".tsv", ".dat", ".txt"}, 16_000_000, "Halo catalog"
        )
        try:
            cat_text = cat_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Halo catalog must be UTF-8 text: {exc}") from exc
        cat_rows = _parse_halo_catalog(cat_text)
        catalog_source = f"uploaded:{cat_name}"
        for crow in cat_rows:
            lm_h_val = crow["log10_mass"] if mass_unit == "msun_h" else crow["log10_mass"] + math.log10(h)
            mh_pt = np.array([10.0 ** lm_h_val], dtype=float)
            msun_pt = mh_pt / h
            z_pt = crow["z"]
            dc_pt = _delta_c_at_z(z_pt, cosmo0)
            try:
                dn_pt = float(np.asarray(tinker_fn(mh_pt, z_pt, cosmo0, delta_c=dc_pt), dtype=float).ravel()[0])
            except TypeError:
                dn_pt = float(np.asarray(tinker_fn(mh_pt, z_pt, cosmo0), dtype=float).ravel()[0])
            b_pt = (
                float(np.asarray(bias_fn(mh_pt, z_pt, cosmo0, delta_c=dc_pt), dtype=float).ravel()[0])
                if callable(bias_fn)
                else None
            )
            c_pt = (
                float(np.asarray(duffy_cls()(msun_pt, z_pt), dtype=float).ravel()[0])
                if callable(duffy_cls)
                else None
            )
            catalog_results.append({
                "halo_id": crow["halo_id"],
                "log10_mass": crow["log10_mass"],
                "z": z_pt,
                "dn_dlnm_h3_mpc3": float(f"{max(dn_pt, 1.0e-30):.5e}"),
                "bias": round(b_pt, 4) if b_pt is not None and math.isfinite(b_pt) else None,
                "c_200": round(c_pt, 3) if c_pt is not None and math.isfinite(c_pt) else None,
            })

    mid_idx = len(hmf_curve) // 2
    if _plot_data is not None:
        _plot_data["hmf_curve"] = hmf_curve

    return {
        "toolkit": "halox",
        "halox_version": halox_version,
        "jax_version": jax_version,
        "redshift": round(redshift, 4),
        "mdef": mdef,
        "delta_c": round(delta_c, 4),
        "mass_unit": mass_unit,
        "autodiff_computed": autodiff_computed,
        "n_mass_bins": n_mass_bins,
        "mid_log10_m_msun": hmf_curve[mid_idx]["log10_m_msun"],
        "mid_dn_dlog10m_mpc3": hmf_curve[mid_idx]["dn_dlog10m_mpc3"],
        "mid_bias": hmf_curve[mid_idx]["bias"],
        "mid_c200": hmf_curve[mid_idx]["c_200"],
        "catalog_source": catalog_source,
        "catalog_evaluated": len(catalog_results),
        "hmf_curve": hmf_curve,
        "catalog_results": catalog_results,
    }


def _figure(res, png_path, plot_data=None):
    import math
    import numpy as np

    curve = res.get("hmf_curve") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(9.4, 3.8), dpi=150)
        if curve:
            ms = [r["log10_m_msun"] for r in curve]
            dn = [r["dn_dlog10m_mpc3"] for r in curve]
            ax0.semilogy(ms, dn, "-", color="#1f4e78", lw=1.8, label=f"Tinker+08 ({res['mdef']})")
            ax0.set_xlabel(r"$\log_{10}(M / M_\odot)$")
            ax0.set_ylabel(r"$dn/d\log_{10}M$ ($\mathrm{Mpc}^{-3}\,\mathrm{dex}^{-1}$)")
            ax0.set_title(f"halox HMF (z={res['redshift']:.2f})")
            ax0.legend(frameon=False, fontsize=8)

            bs = [(r["log10_m_msun"], r["bias"]) for r in curve if r["bias"] is not None]
            if bs:
                ax1.plot([p[0] for p in bs], [p[1] for p in bs], "-", color="#d95f02", lw=1.8, label="Tinker+10 b(M)")
            ad = [(r["log10_m_msun"], r["dln_hmf_dsigma8"]) for r in curve if r["dln_hmf_dsigma8"] is not None]
            if ad:
                ax1_t = ax1.twinx()
                ax1_t.plot([p[0] for p in ad], [p[1] for p in ad], "--", color="#1b9e77", lw=1.4, label=r"$\partial\ln n/\partial\sigma_8$")
                ax1_t.set_ylabel(r"$\partial\ln n/\partial\sigma_8$")
            ax1.set_xlabel(r"$\log_{10}(M / M_\odot)$")
            ax1.set_ylabel("Linear halo bias b(M)")
            ax1.set_title("Bias & JAX autodiff sensitivity")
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
    if curve:
        xs = np.array([r["log10_m_msun"] for r in curve], dtype=float)
        ys = np.array([math.log10(max(r["dn_dlog10m_mpc3"], 1.0e-30)) for r in curve], dtype=float)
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


def analyze(ctx, inputs, options):
    ctx.progress(None, f"running halox + jax (z={options['redshift']}, mdef={options['mdef']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("differentiable halo model", "halox", res["halox_version"], module="halox", jax=res["jax_version"])
    ctx.progress(0.75, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Redshift z", res["redshift"], ""],
        ["Overdensity mdef", res["mdef"], ""],
        ["delta_c", res["delta_c"], ""],
        ["Autodiff sensitivities", str(res["autodiff_computed"]).lower(), ""],
        ["Midpoint log10(M)", res["mid_log10_m_msun"], "Msun"],
        ["Midpoint dn/dlog10M", res["mid_dn_dlog10m_mpc3"], "Mpc^-3 dex^-1"],
        ["Midpoint bias b(M)", res["mid_bias"], ""],
        ["Midpoint c_200", res["mid_c200"], ""],
        ["Catalog halos evaluated", res["catalog_evaluated"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "halox summary")

    hmf_cols = [
        {"id": "log10_m_msun", "label": "log10(M/Msun)"},
        {"id": "dn_dlog10m_mpc3", "label": "dn/dlog10M", "unit": "Mpc^-3 dex^-1"},
        {"id": "sigma_m", "label": "sigma(M)"},
        {"id": "bias", "label": "b(M)"},
        {"id": "c_200", "label": "c_200"},
        {"id": "dln_hmf_dsigma8", "label": "d ln n / d sigma8"},
        {"id": "dln_hmf_domega_m", "label": "d ln n / d Omega_m"},
    ]
    rel = ctx.write_json(
        "hmf.json",
        _table(hmf_cols, [[r[c["id"]] for c in hmf_cols] for r in res["hmf_curve"]]),
    )
    ctx.artifact("table", rel, "halox HMF & sensitivities")

    cat_cols = [
        {"id": "halo_id", "label": "Halo ID"},
        {"id": "log10_mass", "label": "log10(M)"},
        {"id": "z", "label": "z"},
        {"id": "dn_dlnm_h3_mpc3", "label": "dn/dlnM", "unit": "h^3 Mpc^-3"},
        {"id": "bias", "label": "b(M)"},
        {"id": "c_200", "label": "c_200"},
    ]
    rel = ctx.write_json(
        "catalog.json",
        _table(cat_cols, [[r[c["id"]] for c in cat_cols] for r in res["catalog_results"]]),
    )
    ctx.artifact("table", rel, "halox catalog evaluation")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.88, "plotting halox HMF & sensitivities")
        try:
            _figure(res, ctx.out_dir / "halox.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/halox.png", "halox HMF & sensitivities")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "halox_version": res["halox_version"],
        "jax_version": res["jax_version"],
        "mdef": res["mdef"],
        "autodiff_computed": res["autodiff_computed"],
        "mid_dn_dlog10m_mpc3": res["mid_dn_dlog10m_mpc3"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with halox and jax directly."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight halox (JAX) lab run directly.\n\n'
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
        "    print('mid_dn =', res['mid_dn_dlog10m_mpc3'], 'autodiff =', res['autodiff_computed'])\n"
    )
