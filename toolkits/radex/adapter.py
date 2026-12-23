"""RADEX lab adapter: non-LTE molecular line radiative transfer via pythonradex.

`compute` is the whole science path and imports only stdlib and pythonradex.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Run pythonradex non-LTE statistical equilibrium and optionally compare against an observed SLED."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import tempfile

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import pythonradex
            from pythonradex import helpers as pr_helpers
            from pythonradex.radiative_transfer import Source
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'pythonradex'. Install the 'radex' managed environment "
            "(or run: pip install pythonradex)."
        ) from exc

    try:
        pr_version = meta.version("pythonradex")
    except Exception:
        pr_version = str(getattr(pythonradex, "__version__", "installed"))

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

        if resolved.suffix.lower() not in allowed_exts:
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
        return resolved.name, raw_bytes

    mol_specs = {
        "co": {
            "formula": "CO",
            "weight": 28.0,
            "b0_ghz": 57.635968,
            "d0_ghz": 1.835e-4,
            "dipole": 0.11011,
            "k10_100k": 3.3e-11,
            "temp_exp": 0.25,
            "j_report": 12,
        },
        "hcn": {
            "formula": "HCN",
            "weight": 27.0,
            "b0_ghz": 44.315975,
            "d0_ghz": 8.72e-5,
            "dipole": 2.985,
            "k10_100k": 2.2e-11,
            "temp_exp": 0.20,
            "j_report": 8,
        },
        "hco_plus": {
            "formula": "HCO+",
            "weight": 29.0,
            "b0_ghz": 44.594423,
            "d0_ghz": 8.28e-5,
            "dipole": 3.90,
            "k10_100k": 2.0e-10,
            "temp_exp": 0.15,
            "j_report": 8,
        },
        "cs": {
            "formula": "CS",
            "weight": 44.0,
            "b0_ghz": 24.495562,
            "d0_ghz": 4.02e-5,
            "dipole": 1.958,
            "k10_100k": 4.8e-11,
            "temp_exp": 0.25,
            "j_report": 10,
        },
    }

    geom_map = {
        "lvg": ("LVG sphere RADEX", "rectangular", "LVG (Expanding Velocity Gradient)"),
        "uniform_sphere": ("static sphere RADEX", "Gaussian", "Uniform Static Sphere"),
        "plane_parallel_slab": ("static slab", "Gaussian", "Plane-Parallel Slab"),
    }

    mol_key = str(opt["molecule"]).strip().lower()
    if mol_key not in mol_specs:
        raise ValueError(f"Unsupported molecule {mol_key!r}; expected co, hcn, hco_plus, or cs")
    geom_key = str(opt["geometry"]).strip().lower()
    if geom_key not in geom_map:
        raise ValueError(
            f"Unsupported geometry {geom_key!r}; expected lvg, uniform_sphere, or plane_parallel_slab"
        )
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    t_kin_k = float(opt["t_kin_k"])
    log_n_h2 = float(opt["log_n_h2"])
    log_col_density = float(opt["log_col_density"])
    line_width_kms = float(opt["line_width_kms"])
    t_bg_k = float(opt["t_bg_k"])
    use_ng = bool(opt.get("use_ng_acceleration", True))

    for pname, val in (
        ("t_kin_k", t_kin_k),
        ("log_n_h2", log_n_h2),
        ("log_col_density", log_col_density),
        ("line_width_kms", line_width_kms),
        ("t_bg_k", t_bg_k),
    ):
        if not math.isfinite(val):
            raise ValueError(f"RADEX parameter {pname!r} must be finite")

    if t_kin_k < 5.0 or t_kin_k > 2000.0:
        raise ValueError(f"t_kin_k ({t_kin_k}) must be within [5.0, 2000.0] K")
    if log_n_h2 < 1.0 or log_n_h2 > 9.0:
        raise ValueError(f"log_n_h2 ({log_n_h2}) must be within [1.0, 9.0]")
    if log_col_density < 10.0 or log_col_density > 22.0:
        raise ValueError(f"log_col_density ({log_col_density}) must be within [10.0, 22.0]")
    if line_width_kms < 0.1 or line_width_kms > 200.0:
        raise ValueError(f"line_width_kms ({line_width_kms}) must be within [0.1, 200.0] km/s")
    if t_bg_k < 2.725 or t_bg_k > 100.0:
        raise ValueError(f"t_bg_k ({t_bg_k}) must be within [2.725, 100.0] K")

    h_planck = 6.62607015e-27
    k_boltz = 1.380649e-16
    c_light = 2.99792458e10
    h_over_k = h_planck / k_boltz
    debye_to_cgs = 1.0e-18
    km_s_to_cm_s = 1.0e5
    gauss_fac = 1.0644670194312262
    einstein_pref = 64.0 * (math.pi ** 4) / (3.0 * h_planck * (c_light ** 3))
    ghz_to_cminv = 1.0e9 / c_light
    lamda_temps = [5.0, 10.0, 20.0, 30.0, 50.0, 75.0, 100.0, 150.0, 200.0, 300.0, 500.0, 1000.0, 2000.0]

    spec = mol_specs[mol_key]

    def _downward_rate(u, lower, tk):
        t_norm = min(max(tk, 5.0), 2000.0) * 0.01
        t_scale = t_norm ** spec["temp_exp"]
        dj = u - lower
        if mol_key == "co":
            dj_fac = 1.0 if dj == 1 else (1.35 if dj == 2 else 1.4 * math.exp(-0.52 * (dj - 1)))
        else:
            dj_fac = 1.0 if dj == 1 else (0.65 if dj == 2 else 0.75 * math.exp(-0.60 * (dj - 1)))
        j_fac = min(2.2, ((2.0 * u + 1.0) / 3.0) ** 0.18)
        return spec["k10_100k"] * t_scale * dj_fac * j_fac

    def _synth_lamda():
        b_k = h_over_k * float(spec["b0_ghz"]) * 1.0e9
        target_jj1 = max(0.0, 12.0 * max(t_kin_k, 5.0) / max(b_k, 0.1))
        j_needed = math.ceil((-1.0 + math.sqrt(1.0 + 4.0 * target_jj1)) * 0.5)
        j_max = max(int(spec["j_report"]), min(j_needed, 45))
        n_levels = j_max + 1
        lines = [
            "!MOLECULE",
            spec["formula"],
            "!MOLECULAR WEIGHT",
            f"{spec['weight']:.1f}",
            "!NUMBER OF ENERGY LEVELS",
            str(n_levels),
            "!LEVEL + ENERGIES(cm^-1) + WEIGHT + J",
        ]
        for j in range(n_levels):
            jj1 = float(j * (j + 1))
            freq_ghz = spec["b0_ghz"] * jj1 - spec["d0_ghz"] * jj1 * jj1
            e_cm = max(0.0, freq_ghz * ghz_to_cminv)
            lines.append(f"{j + 1:5d} {e_cm:14.6f} {float(2 * j + 1):7.1f} {j:5d}")
        lines.extend([
            "!NUMBER OF RADIATIVE TRANSITIONS",
            str(j_max),
            "!TRANS + UP + LOW + EINSTEINA(s^-1) + FREQ(GHz) + E_u(K)",
        ])
        for j_up in range(1, j_max + 1):
            jf = float(j_up)
            freq_ghz = max(0.1, 2.0 * spec["b0_ghz"] * jf - 4.0 * spec["d0_ghz"] * (jf ** 3))
            nu_hz = freq_ghz * 1.0e9
            mu_cgs = spec["dipole"] * debye_to_cgs
            a_val = einstein_pref * (nu_hz ** 3) * (mu_cgs ** 2) * (jf / (2.0 * jf + 1.0))
            jj1 = float(j_up * (j_up + 1))
            e_cm = max(0.0, (spec["b0_ghz"] * jj1 - spec["d0_ghz"] * jj1 * jj1) * ghz_to_cminv)
            e_up_k = e_cm * c_light * h_over_k
            lines.append(f"{j_up:5d} {j_up + 1:5d} {j_up:5d} {a_val:12.4e} {freq_ghz:14.6f} {e_up_k:10.3f}")
        coll_pairs = [(u, low) for u in range(1, n_levels) for low in range(0, u)]
        lines.extend([
            "!NUMBER OF COLL PARTNERS",
            "1",
            "!COLLISIONS BETWEEN",
            f"1 {spec['formula']}-H2 (LAMDA-calibrated rates)",
            "!NUMBER OF COLL TRANS",
            str(len(coll_pairs)),
            "!NUMBER OF COLL TEMPS",
            str(len(lamda_temps)),
            "!COLL TEMPS",
            " ".join(f"{t:.1f}" for t in lamda_temps),
            "!TRANS + UP + LOW + COLLRATES(cm^3 s^-1)",
        ])
        for idx, (u, low) in enumerate(coll_pairs, start=1):
            rates = " ".join(f"{_downward_rate(u, low, t):.3e}" for t in lamda_temps)
            lines.append(f"{idx:5d} {u + 1:5d} {low + 1:5d} {rates}")
        return "\n".join(lines) + "\n"

    def _parse_observed_sled(raw_text):
        raw_lines = raw_text.splitlines()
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
                    raise ValueError(f"SLED row {line_no} has {len(parts)} columns, expected {len(header)}")
                rmap = dict(zip(header, parts))
                j_raw = rmap.get("j_upper") or rmap.get("j_up") or rmap.get("j") or rmap.get("transition") or rmap.get("line")
                if j_raw is None:
                    raise ValueError("SLED table header must include j_upper (or transition)")
                jm = re.search(r"(\d+)", str(j_raw))
                if not jm:
                    raise ValueError(f"Could not parse upper J quantum number from {j_raw!r} on row {line_no}")
                j_up = int(jm.group(1))
                qty_key = next(
                    (
                        k
                        for k in (
                            "integrated_intensity_k_kms",
                            "w_k_kms",
                            "t_r_k",
                            "flux_cgs",
                            "intensity",
                            "flux",
                        )
                        if k in rmap
                    ),
                    None,
                )
                if qty_key is None:
                    raise ValueError("SLED table header must include an intensity/flux column")
                err_key = next((k for k in ("uncertainty", "err", "error", "sigma") if k in rmap), None)
                try:
                    val = float(rmap[qty_key])
                    unc = float(rmap[err_key]) if err_key is not None else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric SLED value on row {line_no}: {line!r}") from exc
                qty_kind = (
                    "flux_cgs"
                    if qty_key == "flux_cgs"
                    else ("t_r_k" if qty_key == "t_r_k" else "integrated_intensity_k_kms")
                )
            else:
                jm = re.search(r"(\d+)", parts[0])
                if not jm:
                    raise ValueError(f"Could not parse J_upper on row {line_no}: {line!r}")
                j_up = int(jm.group(1))
                try:
                    val = float(parts[1])
                    unc = float(parts[2]) if len(parts) >= 3 else None
                except ValueError as exc:
                    raise ValueError(f"Non-numeric SLED value on row {line_no}: {line!r}") from exc
                qty_kind = "integrated_intensity_k_kms"
            if j_up < 1:
                raise ValueError(f"SLED row {line_no} j_upper={j_up} must be >= 1")
            if not math.isfinite(val):
                raise ValueError(f"SLED row {line_no} has non-finite observed value")
            if unc is not None and (not math.isfinite(unc) or unc <= 0.0):
                raise ValueError(f"SLED row {line_no} uncertainty must be finite and > 0")
            rows.append({"j_upper": j_up, "kind": qty_kind, "value": val, "uncertainty": unc})
        if not rows:
            raise ValueError("Observed SLED table contains zero valid rows")
        return rows

    lamda_raw = inputs_map.get("lamda_datafile")
    custom_lamda_text = None
    custom_lamda_name = None
    if lamda_raw is not None and str(lamda_raw).strip():
        lamda_name, lamda_bytes = _read_confined_bytes(lamda_raw, {".dat", ".txt"}, 16_000_000, "LAMDA datafile")
        custom_lamda_text = lamda_bytes.decode("utf-8")
        if "!MOLECULE" not in custom_lamda_text.upper() or "!NUMBER OF ENERGY LEVELS" not in custom_lamda_text.upper():
            raise ValueError(f"Uploaded file {lamda_name!r} is not a valid LAMDA molecular datafile")
        custom_lamda_name = lamda_name

    obs_raw = inputs_map.get("observations")
    obs_rows = None
    if obs_raw is not None and str(obs_raw).strip():
        _, obs_bytes = _read_confined_bytes(obs_raw, {".csv", ".tsv", ".dat", ".txt"}, 8_000_000, "Observed SLED table")
        obs_rows = _parse_observed_sled(obs_bytes.decode("utf-8"))

    pr_geom, pr_profile, geom_label = geom_map[geom_key]
    n_h2_cm3 = 10.0 ** log_n_h2
    n_mol_cm2 = 10.0 ** log_col_density
    dv_cms = line_width_kms * km_s_to_cm_s
    prof_fac = 1.0 if pr_profile == "rectangular" else gauss_fac
    w_pref = prof_fac * line_width_kms
    flux_pref = (2.0 * math.pi * k_boltz / (c_light ** 3)) * prof_fac * dv_cms
    c3_over_8pi = (c_light ** 3) / (8.0 * math.pi)
    n_mol_over_dv = n_mol_cm2 / (prof_fac * dv_cms)

    def _escape_prob(tau_raw):
        if not math.isfinite(tau_raw):
            return 1.0
        if geom_key == "plane_parallel_slab":
            x = min(max(3.0 * tau_raw, -2.0), 3.0e6)
            if abs(x) < 1.0e-4:
                return 1.0 - 0.5 * x + (x * x) / 6.0 - (x * x * x) / 24.0
            return (1.0 - math.exp(-x)) / x
        tau = min(max(tau_raw, -2.0), 1.0e6)
        if geom_key == "uniform_sphere":
            if abs(tau) < 1.0e-2:
                return 1.0 - 0.375 * tau + 0.1 * tau * tau - (tau * tau * tau) / 48.0
            inv_t = 1.0 / tau
            inv_t2 = inv_t * inv_t
            e = math.exp(-tau)
            return max(1.0e-12, 1.5 * inv_t * (1.0 - 2.0 * inv_t2 + (2.0 * inv_t + 2.0 * inv_t2) * e))
        # Match pythonradex beta_LVG_sphere_RADEX (de Jong et al. 1980 / RADEX matrix.f)
        tau_eff = abs(tau) if tau < -1.0 else tau
        if abs(tau_eff) < 1.0e-3:
            return 1.0
        tau_r = 0.5 * tau_eff
        if tau_eff >= 7.0:
            denom = tau_r * 4.0 * math.sqrt(max(math.log(tau_r / math.sqrt(math.pi)), 1.0e-12))
            beta_val = 2.0 / denom
        else:
            beta_val = 2.0 * (1.0 - math.exp(-2.34 * tau_r)) / (4.68 * tau_r)
        return min(max(beta_val, 0.0), 1.0)

    def _planck_j_nu_k(nu_hz, temp_k):
        t_nu = h_over_k * nu_hz
        if not math.isfinite(temp_k) or abs(temp_k) < 1.0e-6:
            return 0.0
        x = min(max(t_nu / temp_k, -500.0), 500.0)
        if x > 400.0:
            return 0.0
        if abs(x) < 1.0e-6:
            return temp_k
        return t_nu / math.expm1(x)

    def _tr_k(t_nu, tau_coeff, tau, pop_u, pop_l, g_u, g_l, j_bg):
        tau_c = min(max(tau, -50.0), 50.0)
        one_minus_e = -math.expm1(-tau_c)
        if pop_u <= 0.0 or not math.isfinite(pop_u):
            return -j_bg * one_minus_e
        ratio = (pop_l * g_u) / (pop_u * g_l)
        delta = ratio - 1.0
        if not math.isfinite(delta):
            return -j_bg * one_minus_e
        if abs(delta) < 1.0e-6:
            tau_0 = tau_coeff * pop_u
            if abs(tau_c) < 1.0e-4:
                phi = 1.0 - 0.5 * tau_c + (tau_c ** 2) / 6.0 - (tau_c ** 3) / 24.0
            else:
                phi = one_minus_e / tau_c
            emission = t_nu * tau_0 * phi
        else:
            emission = (t_nu / delta) * one_minus_e
        return emission - j_bg * one_minus_e

    log(f"pythonradex {pr_version}: {spec['formula']} ({geom_label}), T_kin={t_kin_k:.1f} K, log n_H2={log_n_h2:.2f}")

    with tempfile.TemporaryDirectory(prefix="radex_lab_") as tmpdir:
        dat_path = Path(tmpdir) / "molecule.dat"
        if custom_lamda_text is not None:
            dat_path.write_text(custom_lamda_text, encoding="utf-8")
            mol_label = custom_lamda_name or "Custom_LAMDA"
            for idx, ln in enumerate(custom_lamda_text.splitlines()):
                if "!MOLECULE" in ln.upper() and idx + 1 < len(custom_lamda_text.splitlines()):
                    cand = custom_lamda_text.splitlines()[idx + 1].strip()
                    if cand:
                        mol_label = cand
                    break
            data_source = "uploaded_lamda"
        else:
            dat_path.write_text(_synth_lamda(), encoding="utf-8")
            mol_label = spec["formula"]
            data_source = "calibrated_lamda"

        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            source = Source(
                datafilepath=str(dat_path),
                geometry=pr_geom,
                line_profile_type=pr_profile,
                width_v=line_width_kms * 1.0e3,
                use_Ng_acceleration=use_ng,
                warn_negative_tau=False,
            )
            partners = list(source.emitting_molecule.coll_transitions.keys())
            if "H2" in partners:
                colliders_si = {"H2": n_h2_cm3 * 1.0e6}
            elif "p-H2" in partners and "o-H2" in partners:
                colliders_si = {"p-H2": 0.25 * n_h2_cm3 * 1.0e6, "o-H2": 0.75 * n_h2_cm3 * 1.0e6}
            elif partners:
                colliders_si = {partners[0]: n_h2_cm3 * 1.0e6}
            else:
                colliders_si = {"H2": n_h2_cm3 * 1.0e6}

            source.update_parameters(
                N=n_mol_cm2 * 1.0e4,
                Tkin=t_kin_k,
                collider_densities=colliders_si,
                ext_background=lambda nu_hz: pr_helpers.B_nu(nu=nu_hz, T=t_bg_k),
                T_dust=0.0,
                tau_dust=0.0,
            )
            source.solve_radiative_transfer()

    rad_trans = source.emitting_molecule.rad_transitions
    level_pop = [fin(x) or 0.0 for x in source.level_pop]
    taus = [fin(x) or 0.0 for x in source.tau_nu0_individual_transitions]
    texs = [fin(x) if fin(x) is not None else t_bg_k for x in source.Tex]
    j_report = min(len(rad_trans), 20 if custom_lamda_text is not None else int(spec["j_report"]))

    transitions = []
    total_cooling = 0.0
    peak_j = 1
    peak_flux = -1.0

    for idx, tr in enumerate(rad_trans):
        nu_hz = fin(getattr(tr, "nu0", getattr(tr, "Delta_E_over_h", 0.0))) or 0.0
        freq_ghz = nu_hz / 1.0e9
        a21 = fin(tr.A21) or 0.0
        up_idx = int(tr.up.index)
        low_idx = int(tr.low.index)
        g_u = fin(tr.up.g) or 1.0
        g_l = fin(tr.low.g) or 1.0
        e_up_k = (fin(tr.up.E) or 0.0) / 1.380649e-23
        pop_u = level_pop[up_idx] if up_idx < len(level_pop) else 0.0
        pop_l = level_pop[low_idx] if low_idx < len(level_pop) else 0.0
        tau = taus[idx] if idx < len(taus) else 0.0
        beta = fin(_escape_prob(tau)) or 1.0

        t_nu = h_over_k * nu_hz
        x_bg = min(max(t_nu / max(t_bg_k, 1.0e-6), 1.0e-8), 500.0)
        n_bg = 0.0 if x_bg > 400.0 else 1.0 / math.expm1(x_bg)
        cooling_rate = fin(
            h_planck * nu_hz * a21 * beta * (pop_u * (1.0 + n_bg) - pop_l * (g_u / max(g_l, 1.0e-12)) * n_bg)
        ) or 0.0
        total_cooling += cooling_rate

        if idx >= j_report:
            continue

        j_bg = _planck_j_nu_k(nu_hz, t_bg_k)
        tau_coeff = (c3_over_8pi / max(nu_hz ** 3, 1.0e-30)) * a21 * n_mol_over_dv
        t_r_k = fin(_tr_k(t_nu, tau_coeff, tau, pop_u, pop_l, g_u, g_l, j_bg)) or 0.0
        w_k_kms = fin(w_pref * t_r_k) or 0.0
        flux_cgs = fin(flux_pref * (nu_hz ** 3) * t_r_k) or 0.0
        t_ex_k = min(max(texs[idx] if idx < len(texs) else t_bg_k, -1.0e4), 1.0e5)

        k_down_sum = 0.0
        if custom_lamda_text is None:
            u_j = idx + 1
            k_down_sum = sum(_downward_rate(u_j, l_j, t_kin_k) for l_j in range(u_j))
        else:
            total_coll_si = sum(v for v in colliders_si.values() if v > 0.0)
            for p_key, c_list in source.emitting_molecule.coll_transitions.items():
                if p_key not in colliders_si or total_coll_si <= 0.0:
                    continue
                p_weight = colliders_si[p_key] / total_coll_si
                for ct in c_list:
                    if int(ct.up.index) == up_idx:
                        c_val = ct.coeffs(t_kin_k)
                        # pythonradex CollisionalTransition.coeffs returns (K12, K21) in m^3/s
                        if hasattr(c_val, "__len__") and len(c_val) >= 2:
                            k21 = float(c_val[1])
                        else:
                            k21 = float(c_val)
                        k_down_sum += p_weight * (fin(k21) or 0.0) * 1.0e6
        n_crit_cm3 = (fin(a21 / k_down_sum) if k_down_sum > 0.0 else None)

        j_up_disp = idx + 1
        j_low_disp = idx
        label = f"J={j_up_disp}-{j_low_disp}" if custom_lamda_text is None else f"L{up_idx}-L{low_idx}"
        if flux_cgs > peak_flux:
            peak_flux = flux_cgs
            peak_j = j_up_disp

        transitions.append({
            "j_upper": j_up_disp,
            "j_lower": j_low_disp,
            "label": label,
            "freq_ghz": round(freq_ghz, 6),
            "e_up_k": round(e_up_k, 3),
            "einstein_a_s_inv": fin(a21),
            "n_crit_cm3": round(n_crit_cm3, 3) if n_crit_cm3 is not None else None,
            "t_ex_k": round(t_ex_k, 4),
            "tau": round(tau, 6),
            "escape_prob": round(beta, 6),
            "t_r_k": round(t_r_k, 6),
            "integrated_intensity_k_kms": round(w_k_kms, 6),
            "surface_flux_cgs": fin(flux_cgs),
        })

    if not transitions:
        raise RuntimeError("pythonradex produced zero radiative transitions")

    obs_comparison = None
    if obs_rows is not None:
        by_j = {t["j_upper"]: t for t in transitions}
        residuals = []
        sq_sum = 0.0
        chi2_sum = 0.0
        chi2_n = 0
        for row in obs_rows:
            tr = by_j.get(row["j_upper"])
            if tr is None:
                continue
            mod_val = tr["surface_flux_cgs"] if row["kind"] == "flux_cgs" else (
                tr["t_r_k"] if row["kind"] == "t_r_k" else tr["integrated_intensity_k_kms"]
            )
            if mod_val is None:
                continue
            diff = row["value"] - mod_val
            sq_sum += diff * diff
            unc = row["uncertainty"]
            if unc is not None and unc > 0.0:
                chi2_sum += (diff / unc) ** 2
                chi2_n += 1
            residuals.append({
                "j_upper": row["j_upper"],
                "label": tr["label"],
                "observed": row["value"],
                "model": mod_val,
                "residual": fin(diff),
                "uncertainty": unc,
            })
        if residuals:
            obs_comparison = {
                "matched_lines": len(residuals),
                "quantity": obs_rows[0]["kind"],
                "rms_residual": fin(math.sqrt(sq_sum / len(residuals))),
                "reduced_chi2": round(chi2_sum / chi2_n, 6) if chi2_n > 0 else None,
                "residuals": residuals,
            }

    j10 = transitions[0]
    r21 = (
        round(transitions[1]["integrated_intensity_k_kms"] / j10["integrated_intensity_k_kms"], 6)
        if len(transitions) >= 2 and abs(j10["integrated_intensity_k_kms"]) > 1.0e-12
        else None
    )
    r31 = (
        round(transitions[2]["integrated_intensity_k_kms"] / j10["integrated_intensity_k_kms"], 6)
        if len(transitions) >= 3 and abs(j10["integrated_intensity_k_kms"]) > 1.0e-12
        else None
    )

    if _plot_data is not None:
        _plot_data["transitions"] = transitions
        _plot_data["observed_comparison"] = obs_comparison
        _plot_data["molecule"] = mol_label

    return {
        "pythonradex_version": pr_version,
        "molecule": mol_label,
        "geometry": geom_key,
        "data_source": data_source,
        "t_kin_k": t_kin_k,
        "log_n_h2": log_n_h2,
        "log_col_density": log_col_density,
        "line_width_kms": line_width_kms,
        "t_bg_k": t_bg_k,
        "peak_sled_j_upper": peak_j,
        "j10_t_ex_k": j10["t_ex_k"],
        "j10_tau": j10["tau"],
        "j10_t_r_k": j10["t_r_k"],
        "j10_w_k_kms": j10["integrated_intensity_k_kms"],
        "r21_ratio": r21,
        "r31_ratio": r31,
        "total_cooling_erg_s_mol": fin(total_cooling),
        "transitions": transitions,
        "observed_comparison": obs_comparison,
    }


def _figure(res, png_path, plot_data=None):
    """Plot molecular SLED (integrated intensity) and excitation temperature / optical depth."""
    import numpy as np

    src = plot_data if plot_data is not None else res
    trans = src.get("transitions") or []
    obs_comp = src.get("observed_comparison")
    mol = src.get("molecule", res.get("molecule", "CO"))

    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, (ax0, ax1) = plt.subplots(1, 2, figsize=(10.2, 4.0), dpi=120)
        if trans:
            j_up = np.array([t["j_upper"] for t in trans], dtype=int)
            w_val = np.array([t["integrated_intensity_k_kms"] for t in trans], dtype=float)
            t_ex = np.array([t["t_ex_k"] for t in trans], dtype=float)
            tau = np.array([t["tau"] for t in trans], dtype=float)

            ax0.plot(j_up, w_val, "-o", color="#1f4e78", lw=1.7, ms=5, label=f"{mol} model SLED")
            if obs_comp and obs_comp.get("quantity") == "integrated_intensity_k_kms":
                pts = obs_comp["residuals"]
                ax0.errorbar(
                    [p["j_upper"] for p in pts],
                    [p["observed"] for p in pts],
                    yerr=[p["uncertainty"] or 0.0 for p in pts],
                    fmt="s",
                    ms=5,
                    color="#d95f02",
                    capsize=2.5,
                    label="Observed SLED",
                )
            ax1.plot(j_up, t_ex, "-o", color="#1b9e77", lw=1.6, ms=4, label=r"$T_{\rm ex}$ (K)")
            ax1_t = ax1.twinx()
            ax1_t.plot(j_up, tau, "--^", color="#7570b3", lw=1.3, ms=4, label=r"$\tau_{\nu_0}$")
            ax1_t.set_ylabel(r"Optical depth $\tau_{\nu_0}$", color="#7570b3")

        ax0.set_xlabel(r"Upper rotational level $J_{\rm up}$")
        ax0.set_ylabel(r"$\int T_R\,dv$ (K km/s)")
        ax0.set_title(f"RADEX SLED ({mol}, Tkin={res['t_kin_k']:.0f} K)")
        ax0.legend(frameon=False, fontsize=8)

        ax1.set_xlabel(r"Upper rotational level $J_{\rm up}$")
        ax1.set_ylabel(r"$T_{\rm ex}$ (K)", color="#1b9e77")
        ax1.set_title(r"Excitation Temperature & Optical Depth")

        fig.tight_layout()
        fig.savefig(png_path)
        plt.close(fig)
        return
    except ImportError:
        pass

    # Pure stdlib+numpy PNG fallback when matplotlib is absent (e.g. minimal radex uv env)
    import struct
    import zlib
    from pathlib import Path

    w_px, h_px = 640, 360
    img = np.full((h_px, w_px, 3), 255, dtype=np.uint8)
    pad_l, pad_r, pad_t, pad_b = 56, 28, 28, 42
    # Plot border
    img[pad_t, pad_l : w_px - pad_r] = (80, 90, 105)
    img[h_px - pad_b, pad_l : w_px - pad_r] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, pad_l] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, w_px - pad_r] = (80, 90, 105)

    def _draw_dot(cx, cy, rad, color):
        y0, y1 = max(0, cy - rad), min(h_px, cy + rad + 1)
        x0, x1 = max(0, cx - rad), min(w_px, cx + rad + 1)
        img[y0:y1, x0:x1] = color

    def _draw_line(x0, y0, x1, y1, color):
        n_s = max(abs(x1 - x0), abs(y1 - y0), 1)
        xs = np.linspace(x0, x1, n_s + 1).astype(int)
        ys = np.linspace(y0, y1, n_s + 1).astype(int)
        for px, py in zip(xs, ys):
            _draw_dot(int(px), int(py), 1, color)

    if trans:
        j_vals = [float(t["j_upper"]) for t in trans]
        w_vals = [float(t["integrated_intensity_k_kms"]) for t in trans]
        j_min, j_max = min(j_vals), max(j_vals)
        y_vals = list(w_vals)
        if obs_comp and obs_comp.get("residuals"):
            y_vals.extend(float(p["observed"]) for p in obs_comp["residuals"])
        y_min = min(0.0, min(y_vals))
        y_max = max(max(y_vals), y_min + 1.0e-6)
        pw = w_px - pad_l - pad_r
        ph = h_px - pad_t - pad_b

        def _to_px(jv, yv):
            fx = (jv - j_min) / max(j_max - j_min, 1.0)
            fy = (yv - y_min) / max(y_max - y_min, 1.0e-9)
            return int(round(pad_l + fx * pw)), int(round(h_px - pad_b - fy * ph))

        pts = [_to_px(jv, yv) for jv, yv in zip(j_vals, w_vals)]
        for a, b in zip(pts[:-1], pts[1:]):
            _draw_line(a[0], a[1], b[0], b[1], (31, 78, 120))
        for px, py in pts:
            _draw_dot(px, py, 3, (31, 78, 120))
        if obs_comp and obs_comp.get("residuals"):
            for p in obs_comp["residuals"]:
                ox, oy = _to_px(float(p["j_upper"]), float(p["observed"]))
                _draw_dot(ox, oy, 4, (217, 95, 2))

    raw = b"".join(b"\x00" + img[row].tobytes() for row in range(h_px))
    def _chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w_px, h_px, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")
    Path(png_path).write_bytes(png_bytes)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def solve(ctx, inputs, options):
    ctx.progress(None, f"running pythonradex non-LTE radiative transfer ({options['molecule']})")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("non-LTE radiative transfer", "pythonradex", res["pythonradex_version"], module="pythonradex")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Molecule", res["molecule"], ""],
        ["Geometry", res["geometry"], ""],
        ["Peak SLED J_up", res["peak_sled_j_upper"], ""],
        ["J=1-0 T_ex", res["j10_t_ex_k"], "K"],
        ["J=1-0 tau", res["j10_tau"], ""],
        ["J=1-0 T_R", res["j10_t_r_k"], "K"],
        ["J=1-0 W", res["j10_w_k_kms"], "K km/s"],
        ["R_21 (2-1 / 1-0)", res["r21_ratio"], ""],
        ["R_31 (3-1 / 1-0)", res["r31_ratio"], ""],
        ["Total cooling", res["total_cooling_erg_s_mol"], "erg/s/mol"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "RADEX summary diagnostics")

    tr_cols = [
        {"id": "label", "label": "Transition"},
        {"id": "freq_ghz", "label": "$\\nu_0$", "unit": "GHz"},
        {"id": "e_up_k", "label": "$E_u/k$", "unit": "K"},
        {"id": "t_ex_k", "label": "$T_{\\rm ex}$", "unit": "K"},
        {"id": "tau", "label": "$\\tau_{\\nu_0}$"},
        {"id": "t_r_k", "label": "$T_R$", "unit": "K"},
        {"id": "integrated_intensity_k_kms", "label": "Integrated T_R", "unit": "K km/s"},
        {"id": "surface_flux_cgs", "label": "Surface Flux", "unit": "erg/s/cm^2"},
    ]
    rel = ctx.write_json(
        "transitions.json",
        _table(tr_cols, [[r[c["id"]] for c in tr_cols] for r in res["transitions"]]),
    )
    ctx.artifact("table", rel, "RADEX molecular line transitions")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting molecular SLED and excitation")
        try:
            _figure(res, ctx.out_dir / "sled.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/sled.png", "RADEX SLED & excitation")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "pythonradex_version": res["pythonradex_version"],
        "molecule": res["molecule"],
        "j10_t_ex_k": res["j10_t_ex_k"],
        "j10_w_k_kms": res["j10_w_k_kms"],
        "r21_ratio": res["r21_ratio"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with pythonradex directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight RADEX lab run with pythonradex directly.\n\n'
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
        "    print('molecule =', res['molecule'], 'J=1-0 T_ex =', res['j10_t_ex_k'])\n"
    )
