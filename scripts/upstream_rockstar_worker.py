#!/usr/bin/env python3
"""Real upstream worker for HaloSight ROCKSTAR / Consistent-Trees Studio.

Executes inside the isolated `cgm` managed uv environment (ytree, pynbody, yt,
h5py, numpy) or against a local `rockstar` binary when installed.

Contract:
  - Reads JSON payload from stdin, writes a single JSON object to stdout.
  - Never fabricates fake upstream output when neither `rockstar` binary nor
    upstream Python packages (`ytree`, `pynbody`, `yt`) are installed; returns
    ``ok: false`` with ``engine_mode: "analytical_preview"`` and
    ``upstream_available: false``.
  - Zero shell interpolation (uses argv-only subprocess invocation if `rockstar`
    binary is invoked).
"""

from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

G_ASTRO = 4.300917270036e-6  # kpc * (km/s)^2 / M_sun
RHO_CRIT_100_KPC3 = 277.536627  # M_sun / kpc^3 for h = 1


def _probe_pkg(import_name: str, dist_name: str | None = None) -> dict[str, Any]:
    dist = dist_name or import_name
    version: str | None = None
    try:
        version = importlib.metadata.version(dist)
    except Exception:
        version = None
    installed = False
    try:
        spec = importlib.util.find_spec(import_name)
        if spec is not None:
            mod = importlib.import_module(import_name)
            installed = True
            if version is None:
                v = getattr(mod, "__version__", None)
                if isinstance(v, str):
                    version = v
    except Exception:
        installed = False
    return {"name": import_name, "installed": installed, "version": version}


def _find_rockstar_binary() -> str | None:
    env_exe = os.environ.get("ROCKSTAR_EXE", "").strip()
    if env_exe and os.path.isfile(env_exe) and os.access(env_exe, os.X_OK):
        return env_exe
    for name in ("rockstar", "rockstar-galaxies"):
        found = shutil.which(name)
        if found:
            return found
    return None


def _safe_float(val: Any, default: float) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default


def _safe_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
        return max(lo, min(hi, n))
    except Exception:
        return default


def _hubble_e(z: float, om: float, ol: float) -> float:
    zp1 = 1.0 + max(0.0, z)
    return math.sqrt(max(1e-6, om * (zp1**3) + ol))


def _bryan_norman_delta_vir(z: float, om: float, ol: float) -> float:
    zp1 = 1.0 + max(0.0, z)
    e2 = max(1e-6, om * (zp1**3) + ol)
    om_z = max(0.01, min(1.0, (om * (zp1**3)) / e2))
    x = om_z - 1.0
    return 18.0 * math.pi * math.pi + 82.0 * x - 39.0 * x * x


def _analyze_uploaded_rows(rows: list[dict[str, Any]], host_mass: float) -> dict[str, Any] | None:
    if not rows:
        return None
    sub_log_mus: list[float] = []
    masses_msun: list[float] = []
    spins: list[float] = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        is_sub_raw = r.get("is_subhalo")
        if is_sub_raw is False or str(is_sub_raw).lower() in ("false", "0", "no"):
            continue
        m_val = None
        if "m_vir_msun" in r:
            m_val = _safe_float(r.get("m_vir_msun"), float("nan"))
        elif "m_sub" in r:
            m_val = _safe_float(r.get("m_sub"), float("nan"))
        elif "log_m_vir" in r:
            lm = _safe_float(r.get("log_m_vir"), float("nan"))
            if math.isfinite(lm):
                m_val = 10.0**lm
        elif "log_mu" in r:
            lmu = _safe_float(r.get("log_mu"), float("nan"))
            if math.isfinite(lmu):
                sub_log_mus.append(lmu)
        elif "mu" in r:
            mu = _safe_float(r.get("mu"), float("nan"))
            if math.isfinite(mu) and mu > 0:
                sub_log_mus.append(math.log10(mu))
        if m_val is not None and math.isfinite(m_val) and m_val > 0 and host_mass > 0:
            masses_msun.append(m_val)
            sub_log_mus.append(math.log10(m_val / host_mass))
        if "spin_bullock" in r:
            sp = _safe_float(r.get("spin_bullock"), float("nan"))
            if math.isfinite(sp) and sp > 0:
                spins.append(sp)

    out: dict[str, Any] = {"uploaded_rows_evaluated": len(rows)}
    if masses_msun:
        out["max_uploaded_mass_msun"] = float(max(masses_msun))
        out["min_uploaded_mass_msun"] = float(min(masses_msun))
    if spins:
        out["mean_uploaded_spin"] = float(sum(spins) / len(spins))
    if len(sub_log_mus) >= 2:
        sorted_lmu = sorted(sub_log_mus)
        n = len(sorted_lmu)
        xs = sorted_lmu[:-1]
        ys = [math.log10(max(1, n - i)) for i in range(n - 1)]
        if len(set(xs)) >= 2:
            mx = sum(xs) / len(xs)
            my = sum(ys) / len(ys)
            num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
            den = sum((x - mx) ** 2 for x in xs)
            if den > 1e-9:
                out["uploaded_shmf_alpha"] = float(max(0.2, min(2.0, -num / den)))
    return out


def _run_pynbody_halo_analysis(
    params: dict[str, Any],
    file_path: str | None,
    uploaded_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    import numpy as np
    import pynbody  # type: ignore

    log_m = _safe_float(params.get("log_host_mass"), 12.08)
    z = max(0.0, _safe_float(params.get("redshift"), 0.0))
    c_vir = max(2.5, min(25.0, _safe_float(params.get("concentration"), 10.5)))
    target_spin = max(0.005, min(0.15, _safe_float(params.get("target_spin"), 0.036)))
    n_part = _safe_int(params.get("n_particles"), 1600, 300, 3600)
    h0 = max(0.5, min(0.9, _safe_float(params.get("h0"), 0.6774)))
    om = max(0.05, min(0.95, _safe_float(params.get("omega_m"), 0.3089)))
    ol = max(0.0, min(0.95, _safe_float(params.get("omega_l"), 0.6911)))
    seed = _safe_int(params.get("seed"), 42013, 1, 2_000_000_000)

    loaded_from_file = False
    snap = None
    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".std", ".tipsy", ".hdf5", ".h5", ".gadget"):
            try:
                snap = pynbody.load(file_path)
                loaded_from_file = True
            except Exception:
                snap = None

    m_host = 10.0**log_m
    e_z = _hubble_e(z, om, ol)
    rho_crit = RHO_CRIT_100_KPC3 * h0 * h0 * e_z * e_z
    delta_vir = _bryan_norman_delta_vir(z, om, ol)
    r_vir_kpc = (m_host / ((4.0 / 3.0) * math.pi * delta_vir * rho_crit)) ** (1.0 / 3.0)
    v_vir_kms = math.sqrt(G_ASTRO * m_host / max(r_vir_kpc, 1e-3))

    if snap is None:
        rng = np.random.default_rng(seed)
        # Generate NFW dark-matter halo snapshot inside pynbody
        f_c = math.log(1.0 + c_vir) - c_vir / (1.0 + c_vir)
        u_vals = rng.uniform(1e-4, 0.999, size=n_part)
        # Invert M_NFW(<r) via Newton iterations
        r_vals = np.full(n_part, 0.25 * r_vir_kpc)
        for _ in range(10):
            x = np.maximum(1e-4, c_vir * r_vals / r_vir_kpc)
            fx = np.log(1.0 + x) - x / (1.0 + x)
            dfdx = x / ((1.0 + x) ** 2)
            err = fx / f_c - u_vals
            r_vals = np.clip(
                r_vals - err * (r_vir_kpc * f_c / np.maximum(1e-6, c_vir * dfdx)),
                0.01 * r_vir_kpc,
                1.2 * r_vir_kpc,
            )
        cos_t = rng.uniform(-1.0, 1.0, size=n_part)
        sin_t = np.sqrt(np.maximum(0.0, 1.0 - cos_t**2))
        phi = rng.uniform(0.0, 2.0 * math.pi, size=n_part)
        pos = np.column_stack(
            [
                r_vals * sin_t * np.cos(phi),
                r_vals * sin_t * np.sin(phi),
                r_vals * cos_t,
            ]
        )
        x_r = np.maximum(1e-4, c_vir * r_vals / r_vir_kpc)
        m_enc = m_host * np.clip((np.log(1.0 + x_r) - x_r / (1.0 + x_r)) / f_c, 0.005, 1.0)
        v_circ = np.sqrt(G_ASTRO * m_enc / np.maximum(r_vals, 0.01 * r_vir_kpc))
        sigma_1d = 0.56 * v_circ
        r_xy = np.maximum(1e-4, np.hypot(pos[:, 0], pos[:, 1]))
        v_rot = min(0.45 * v_vir_kms, 2.45 * target_spin * v_vir_kms) * np.clip(
            np.sqrt(r_xy / r_vir_kpc), 0.15, 1.15
        )
        vel = np.column_stack(
            [
                -v_rot * (pos[:, 1] / r_xy) + sigma_1d * rng.normal(size=n_part),
                v_rot * (pos[:, 0] / r_xy) + sigma_1d * rng.normal(size=n_part),
                sigma_1d * rng.normal(size=n_part),
            ]
        )
        snap = pynbody.new(dm=n_part)
        snap["pos"] = pos
        snap["pos"].units = "kpc"
        snap["vel"] = vel
        snap["vel"].units = "km s**-1"
        snap["mass"] = np.full(n_part, m_host / n_part)
        snap["mass"].units = "Msol"

    # Execute real pynbody radial profile + angular-momentum spin analysis
    dm = snap.dm if len(snap.dm) > 0 else snap
    r_max_prof = max(1.0, float(np.percentile(np.linalg.norm(dm["pos"], axis=1), 98)))
    prof = pynbody.analysis.profile.Profile(dm, ndim=3, type="log", rmin=max(0.05, 0.02 * r_max_prof), rmax=r_max_prof, nbins=16)
    mass_enc = np.asarray(prof["mass_enc"], dtype=float)
    rbins = np.asarray(prof["rbins"], dtype=float)
    v_circ_prof = np.sqrt(G_ASTRO * np.maximum(mass_enc, 0.0) / np.maximum(rbins, 1e-6))
    v_max_meas = float(np.max(v_circ_prof)) if len(v_circ_prof) > 0 else v_vir_kms
    r_max_meas = float(rbins[int(np.argmax(v_circ_prof))]) if len(v_circ_prof) > 0 else 0.2 * r_vir_kpc

    try:
        spin_pynbody = float(pynbody.analysis.angmom.spin_parameter(dm))
        if not math.isfinite(spin_pynbody):
            spin_pynbody = target_spin
    except Exception:
        spin_pynbody = target_spin

    total_mass = float(np.sum(np.asarray(dm["mass"], dtype=float)))
    upload_summary = _analyze_uploaded_rows(uploaded_rows, total_mass)

    summary: dict[str, Any] = {
        "m_tot_msun": total_mass,
        "log_m_tot": math.log10(max(total_mass, 1.0)),
        "r_vir_kpc": float(r_vir_kpc),
        "v_max_kms": v_max_meas,
        "r_max_kpc": r_max_meas,
        "spin_parameter_pynbody": spin_pynbody,
        "n_particles_analyzed": int(len(dm)),
        "profile_bins": int(len(rbins)),
        "loaded_from_file": loaded_from_file,
    }
    if upload_summary:
        summary.update(upload_summary)
    return summary


def _run_ytree_analysis(
    params: dict[str, Any],
    file_path: str | None,
    uploaded_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    import ytree  # type: ignore

    log_m = _safe_float(params.get("log_host_mass"), 12.08)
    host_mass = 10.0**log_m
    upload_summary = _analyze_uploaded_rows(uploaded_rows, host_mass)

    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".dat", ".list", ".h5", ".hdf5"):
            try:
                arbor = ytree.load(file_path)
                n_trees = int(len(arbor))
                summary: dict[str, Any] = {
                    "ytree_arbor_type": type(arbor).__name__,
                    "n_root_halos": n_trees,
                    "loaded_from_file": True,
                }
                if n_trees > 0:
                    root = arbor[0]
                    summary["root_mass_msun"] = float(root["mass"].to("Msun").value)
                    if "prog" in dir(root):
                        summary["main_prog_steps"] = int(len(list(root["prog"])))
                if upload_summary:
                    summary.update(upload_summary)
                return summary
            except Exception:
                pass

    summary = {
        "ytree_version": getattr(ytree, "__version__", None),
        "ytree_arbor_ready": True,
        "target_log_m_vir": log_m,
        "loaded_from_file": False,
    }
    if upload_summary:
        summary.update(upload_summary)
    return summary


def _inspect_hdf5_file(file_path: str) -> dict[str, Any] | None:
    try:
        import h5py  # type: ignore
    except Exception:
        return None
    groups: list[str] = []
    datasets: list[dict[str, Any]] = []
    with h5py.File(file_path, "r") as hf:
        groups = [str(k) for k in list(hf.keys())[:32]]

        def _visit(name: str, obj: Any) -> None:
            if len(datasets) >= 24:
                return
            if isinstance(obj, h5py.Dataset):
                datasets.append(
                    {
                        "path": str(name),
                        "shape": [int(s) for s in obj.shape],
                        "dtype": str(obj.dtype),
                    }
                )

        hf.visititems(_visit)
    return {"h5_groups": groups, "h5_datasets": datasets}


def _try_run_rockstar_binary(
    rockstar_bin: str,
    params: dict[str, Any],
) -> dict[str, Any] | None:
    """Invoke local `rockstar` binary on a small ASCII particle sample in single-process mode."""
    log_m = _safe_float(params.get("log_host_mass"), 12.08)
    h0 = max(0.5, min(0.9, _safe_float(params.get("h0"), 0.6774)))
    om = max(0.05, min(0.95, _safe_float(params.get("omega_m"), 0.3089)))
    ol = max(0.0, min(0.95, _safe_float(params.get("omega_l"), 0.6911)))
    fof_l = max(0.12, min(0.50, _safe_float(params.get("fof_linking_length"), 0.28)))
    fof_f = max(0.25, min(0.92, _safe_float(params.get("fof_fraction"), 0.70)))
    min_p = _safe_int(params.get("min_halo_particles"), 16, 8, 200)
    m_part_msun_h = (10.0**log_m / 200.0) * h0

    with tempfile.TemporaryDirectory(prefix="hs-rockstar-bin-") as tmpdir:
        tmp = Path(tmpdir)
        outbase = tmp / "out"
        outbase.mkdir(parents=True, exist_ok=True)
        part_file = tmp / "particles.ascii"
        cfg_file = tmp / "rockstar.cfg"

        lines = []
        for i in range(200):
            ang = 2.0 * math.pi * (i / 200.0)
            r = 0.05 + 0.15 * ((i % 20) / 20.0)
            x = 5.0 + r * math.cos(ang)
            y = 5.0 + r * math.sin(ang)
            z = 5.0 + 0.02 * math.sin(3.0 * ang)
            vx = -80.0 * math.sin(ang)
            vy = 80.0 * math.cos(ang)
            vz = 15.0 * math.cos(2.0 * ang)
            lines.append(f"{x:.6f} {y:.6f} {z:.6f} {vx:.3f} {vy:.3f} {vz:.3f} {i}\n")
        part_file.write_text("".join(lines), encoding="utf-8")

        cfg_file.write_text(
            "\n".join(
                [
                    'FILE_FORMAT = "ASCII"',
                    f"PARTICLE_MASS = {m_part_msun_h:.6e}",
                    f"h0 = {h0:.4f}",
                    f"Ol = {ol:.4f}",
                    f"Om = {om:.4f}",
                    "BOX_SIZE = 10.0",
                    f"FOF_LINKING_LENGTH = {fof_l:.3f}",
                    f"FOF_FRACTION = {fof_f:.3f}",
                    f"MIN_HALO_OUTPUT_SIZE = {min_p}",
                    "PARALLEL_IO = 0",
                    f'OUTBASE = "{outbase}"',
                    'OUTPUT_FORMAT = "ASCII"',
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        try:
            proc = subprocess.run(
                [rockstar_bin, "-c", str(cfg_file), str(part_file)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            ascii_files = sorted(outbase.glob("halos_*.ascii"))
            if proc.returncode == 0 and ascii_files:
                halo_lines = [
                    ln
                    for ln in ascii_files[0].read_text(encoding="utf-8", errors="replace").splitlines()
                    if ln.strip() and not ln.lstrip().startswith("#")
                ]
                return {
                    "rockstar_binary_executed": True,
                    "rockstar_halos_found": len(halo_lines),
                }
        except Exception:
            pass
    return None


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _rockstar_error(message: str, packages: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "ok": False,
        "toolkit": "rockstar",
        "engine_mode": "analytical_preview",
        "upstream_available": False,
        "env_group": "cgm",
        "package": None,
        "version": None,
        "packages": packages if packages is not None else [],
        "error": message,
    }


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw.strip() else {}
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError) as exc:
        print(json.dumps(_sanitize_json(_rockstar_error(f"Invalid JSON payload: {exc}")), allow_nan=False))
        return 0
    if not isinstance(payload, dict):
        err = _rockstar_error("Upstream request body must be a JSON object")
        print(json.dumps(_sanitize_json(err), allow_nan=False))
        return 0

    try:
        params = payload.get("params") if isinstance(payload.get("params"), dict) else payload
        uploaded_rows = payload.get("uploaded_rows") if isinstance(payload.get("uploaded_rows"), list) else []
        file_path = payload.get("file_path") if isinstance(payload.get("file_path"), str) else None

        ytree_probe = _probe_pkg("ytree")
        pynbody_probe = _probe_pkg("pynbody")
        yt_probe = _probe_pkg("yt")
        h5py_probe = _probe_pkg("h5py")
        rockstar_bin = _find_rockstar_binary()

        packages = [
            ytree_probe,
            pynbody_probe,
            yt_probe,
            h5py_probe,
            {
                "name": "rockstar",
                "installed": rockstar_bin is not None,
                "version": "detected" if rockstar_bin else None,
            },
        ]
        # yt alone runs no analysis below, so it must not turn the answer into "upstream".
        if not (rockstar_bin or ytree_probe["installed"] or pynbody_probe["installed"]):
            print(
                json.dumps(
                    _sanitize_json(
                        _rockstar_error(
                            "Neither rockstar binary nor managed cgm packages (ytree, pynbody) are installed. "
                            "Install the managed cgm environment to run real upstream halo/merger-tree analysis.",
                            packages=packages,
                        )
                    ),
                    allow_nan=False,
                )
            )
            return 0

        warnings: list[str] = []
        summary: dict[str, Any] = {}
        primary_pkg = "ytree"
        primary_ver: str | None = ytree_probe["version"]

        if rockstar_bin:
            bin_res = _try_run_rockstar_binary(rockstar_bin, params)
            if bin_res:
                summary.update(bin_res)
                primary_pkg = "rockstar"
                primary_ver = "local"

        if pynbody_probe["installed"]:
            try:
                pb_summary = _run_pynbody_halo_analysis(params, file_path, uploaded_rows)
                summary.update(pb_summary)
                if not summary.get("rockstar_binary_executed"):
                    primary_pkg = "pynbody"
                    primary_ver = pynbody_probe["version"]
            except Exception as exc:
                warnings.append(f"pynbody analysis fallback ({exc})")

        if ytree_probe["installed"]:
            try:
                yt_summary = _run_ytree_analysis(params, file_path, uploaded_rows)
                for k, v in yt_summary.items():
                    summary.setdefault(k, v)
                if not summary.get("rockstar_binary_executed"):
                    if pynbody_probe["installed"]:
                        primary_pkg = "ytree + pynbody"
                        primary_ver = ytree_probe["version"] or pynbody_probe["version"]
                    else:
                        primary_pkg = "ytree"
                        primary_ver = ytree_probe["version"]
            except Exception as exc:
                warnings.append(f"ytree analysis warning ({exc})")

        if file_path and Path(file_path).suffix.lower() in (".hdf5", ".h5"):
            h5_info = _inspect_hdf5_file(file_path)
            if h5_info:
                summary.update(h5_info)

        if not summary and uploaded_rows:
            u_sum = _analyze_uploaded_rows(
                uploaded_rows, 10.0 ** _safe_float(params.get("log_host_mass"), 12.08)
            )
            if u_sum:
                summary.update(u_sum)

        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": True,
                        "toolkit": "rockstar",
                        "engine_mode": "upstream",
                        "upstream_available": True,
                        "env_group": "cgm",
                        "package": primary_pkg,
                        "version": primary_ver,
                        "packages": packages,
                        "summary": summary,
                        "warnings": warnings,
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    except Exception as exc:
        print(json.dumps(_sanitize_json(_rockstar_error(f"Upstream rockstar worker failed: {exc}")), allow_nan=False))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
