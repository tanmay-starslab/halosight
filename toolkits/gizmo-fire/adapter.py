"""GIZMO / FIRE-2 lab adapter wrapping gizmo_analysis.io.Read.

`compute` is the whole science path and imports only stdlib, numpy, h5py, and gizmo_analysis.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(snap_path, opt, log=print):
    """Read a GIZMO/FIRE-2 HDF5 snapshot with gizmo_analysis and compute SFR and outflow loading."""
    import importlib.metadata as meta
    import math
    import shutil
    import tempfile
    from pathlib import Path
    import numpy as np

    try:
        import h5py
        import gizmo_analysis as gizmo
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'gizmo_analysis' (or 'h5py'). "
            "Install the 'cgm' managed environment (or run: pip install gizmo-analysis h5py)."
        ) from exc

    try:
        gz_version = meta.version("gizmo-analysis")
    except Exception:
        gz_version = str(getattr(gizmo, "__version__", "installed"))

    p = Path(snap_path)
    if not p.is_file():
        raise ValueError(f"GIZMO snapshot not found: {p}")
    with p.open("rb") as fh:
        if fh.read(8) != b"\x89HDF\r\n\x1a\n":
            raise ValueError(f"{p.name} is not a valid HDF5 file (missing HDF5 magic bytes)")

    with h5py.File(p, "r") as h5:
        keys = set(h5.keys())
        if "Header" not in keys:
            raise ValueError(f"{p.name} has no /Header group; expected a GIZMO/FIRE-2 HDF5 snapshot")
        hdr_keys = set(h5["Header"].attrs.keys())
        for req_attr in ("Redshift", "BoxSize", "NumPart_Total"):
            if req_attr not in hdr_keys:
                raise ValueError(f"{p.name} /Header is missing required attribute '{req_attr}'")
        has_gas = "PartType0" in keys
        has_star = "PartType4" in keys
        if not (has_gas or has_star):
            raise ValueError(f"{p.name} has neither /PartType0 (gas) nor /PartType4 (stars)")

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    species = []
    if has_gas:
        species.append("gas")
    if has_star:
        species.append("star")

    with tempfile.TemporaryDirectory(prefix="halosight_gizmo_") as tmp_dir:
        snap_link = Path(tmp_dir) / "snapshot_000.hdf5"
        try:
            snap_link.symlink_to(p.resolve())
        except OSError:
            shutil.copy2(p, snap_link)

        header = gizmo.io.Read.read_header(
            simulation_directory=tmp_dir,
            snapshot_directory=".",
            snapshot_value_kind="index",
            snapshot_value=0,
            verbose=False,
        )
        try:
            part = gizmo.io.Read.read_snapshots(
                species=species,
                snapshot_value_kind="index",
                snapshot_values=0,
                simulation_directory=tmp_dir,
                snapshot_directory=".",
                assign_hosts=True,
                verbose=False,
            )
        except Exception:
            part = gizmo.io.Read.read_snapshots(
                species=species,
                snapshot_value_kind="index",
                snapshot_values=0,
                simulation_directory=tmp_dir,
                snapshot_directory=".",
                assign_hosts=False,
                verbose=False,
            )

    redshift = fin(header.get("redshift"))
    box_kpc_h = fin(header.get("box.length"))
    hubble = fin(header.get("hubble"))
    p_nums = header.get("particle.numbers.total")
    n_gas = int(p_nums[0]) if p_nums is not None and len(p_nums) > 0 else 0
    n_star = int(p_nums[4]) if p_nums is not None and len(p_nums) > 4 else 0

    r_vir_kpc = float(opt["r_vir_kpc"])
    center = np.zeros(3, dtype=float)
    if "star" in part and "position" in part["star"] and len(part["star"]["position"]) > 0:
        center = np.median(np.asarray(part["star"]["position"], dtype=float), axis=0)
    elif "gas" in part and "position" in part["gas"] and len(part["gas"]["position"]) > 0:
        center = np.median(np.asarray(part["gas"]["position"], dtype=float), axis=0)

    sfr_10myr = None
    sfr_100myr = None
    stellar_mass_msun = None
    if "star" in part and "mass" in part["star"] and len(part["star"]["mass"]) > 0:
        smass = np.asarray(part["star"]["mass"], dtype=float)
        stellar_mass_msun = fin(np.sum(smass))
        try:
            ages_gyr = np.asarray(part["star"].prop("age"), dtype=float)
            sfr_10myr = fin(np.sum(smass[ages_gyr <= 0.01]) / 1.0e7)
            sfr_100myr = fin(np.sum(smass[ages_gyr <= 0.10]) / 1.0e8)
        except Exception:
            pass

    gas_mass_msun = None
    mdot_out_025 = None
    v_out_95_025 = None
    eta_m_025 = None
    eta_z_025 = None
    if "gas" in part and "position" in part["gas"] and len(part["gas"]["position"]) > 0:
        gpos = np.asarray(part["gas"]["position"], dtype=float) - center
        gvel = np.asarray(part["gas"]["velocity"], dtype=float)
        gmass = np.asarray(part["gas"]["mass"], dtype=float)
        gas_mass_msun = fin(np.sum(gmass))
        gr = np.linalg.norm(gpos, axis=1)
        safe_r = np.where(gr > 1e-9, gr, 1.0)
        gvr = np.sum(gpos * gvel, axis=1) / safe_r
        shell = (gr >= 0.20 * r_vir_kpc) & (gr <= 0.30 * r_vir_kpc) & (gvr > 0.0)
        dr_kpc = 0.10 * r_vir_kpc
        kms_per_kpc_to_yr_inv = 1.0227e-9
        if np.any(shell):
            mdot_val = float(np.sum(gmass[shell] * gvr[shell] / dr_kpc) * kms_per_kpc_to_yr_inv)
            mdot_out_025 = fin(mdot_val)
            v_out_95_025 = fin(np.percentile(gvr[shell], 95.0))
            if sfr_10myr is not None and sfr_10myr > 1e-6:
                eta_m_025 = fin(mdot_val / sfr_10myr)
                try:
                    gz = np.asarray(part["gas"].prop("massfraction.metals"), dtype=float)
                    mdot_z = float(
                        np.sum(gmass[shell] * gz[shell] * gvr[shell] / dr_kpc) * kms_per_kpc_to_yr_inv
                    )
                    eta_z_025 = fin(min(1.0, max(0.0, mdot_z / (0.032 * sfr_10myr))))
                except Exception:
                    pass

    log(f"gizmo_analysis {gz_version}: loaded {p.name}, z={redshift}, n_gas={n_gas}, n_star={n_star}")
    return {
        "gizmo_analysis_version": gz_version,
        "redshift": redshift,
        "box_size_kpc_h": box_kpc_h,
        "hubble_param": hubble,
        "r_vir_kpc": r_vir_kpc,
        "n_gas": n_gas,
        "n_star": n_star,
        "gas_mass_msun": gas_mass_msun,
        "stellar_mass_msun": stellar_mass_msun,
        "sfr_10myr_msun_yr": sfr_10myr,
        "sfr_100myr_msun_yr": sfr_100myr,
        "mdot_out_025rvir_msun_yr": mdot_out_025,
        "v_out_95_025rvir_kms": v_out_95_025,
        "eta_m_025rvir": eta_m_025,
        "eta_z_025rvir": eta_z_025,
    }


def _figure(snap_path, opt, png_path):
    """Plot gas radial velocity vs radius using gizmo_analysis."""
    import shutil
    import tempfile
    from pathlib import Path
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    import gizmo_analysis as gizmo

    p = Path(snap_path).resolve()
    with tempfile.TemporaryDirectory(prefix="halosight_gizmo_fig_") as tmp_dir:
        link = Path(tmp_dir) / "snapshot_000.hdf5"
        try:
            link.symlink_to(p)
        except OSError:
            shutil.copy2(p, link)
        part = gizmo.io.Read.read_snapshots(
            species=["gas", "star"],
            snapshot_value_kind="index",
            snapshot_values=0,
            simulation_directory=tmp_dir,
            snapshot_directory=".",
            assign_hosts=False,
            verbose=False,
        )
    center = np.zeros(3, dtype=float)
    if "star" in part and "position" in part["star"] and len(part["star"]["position"]) > 0:
        center = np.median(np.asarray(part["star"]["position"], dtype=float), axis=0)
    fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=120)
    if "gas" in part and "position" in part["gas"] and len(part["gas"]["position"]) > 0:
        gpos = np.asarray(part["gas"]["position"], dtype=float) - center
        gvel = np.asarray(part["gas"]["velocity"], dtype=float)
        r = np.linalg.norm(gpos, axis=1)
        vr = np.sum(gpos * gvel, axis=1) / np.where(r > 1e-9, r, 1.0)
        ax.scatter(r, vr, s=16, alpha=0.8, color="#1f4e78", label="Gas particles")
        rvir = float(opt["r_vir_kpc"])
        ax.axvspan(0.20 * rvir, 0.30 * rvir, color="#d95f02", alpha=0.14, label="0.20-0.30 R_vir shell")
        ax.axhline(0.0, color="#666666", ls="--", lw=0.9)
        ax.set_xlabel("Radius (kpc)")
        ax.set_ylabel(r"Radial velocity $v_r$ (km/s)")
        ax.legend(frameon=False, fontsize=8)
    ax.set_title("FIRE-2 radial gas kinematics (gizmo_analysis)")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze_fire(ctx, inputs, options):
    ctx.progress(None, "loading FIRE-2 snapshot with gizmo_analysis")
    res = compute(inputs["snapshot"], options, log=ctx.log)
    ctx.engine("read snapshot, SFR, 0.25 R_vir outflow loading", "gizmo-analysis",
               res["gizmo_analysis_version"], module="gizmo_analysis")
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "redshift", "label": "Redshift"},
        {"id": "n_gas", "label": "Gas"},
        {"id": "n_star", "label": "Stars"},
        {"id": "sfr_10myr_msun_yr", "label": "SFR (10 Myr)", "unit": "Msun/yr"},
        {"id": "mdot_out_025rvir_msun_yr", "label": "$\\dot{M}_{\\rm out}$", "unit": "Msun/yr"},
        {"id": "v_out_95_025rvir_kms", "label": "$v_{\\rm out,95}$", "unit": "km/s"},
        {"id": "eta_m_025rvir", "label": "$\\eta_M$"},
    ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "GIZMO / FIRE-2 outflow summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting radial outflow velocity")
        try:
            _figure(inputs["snapshot"], options, ctx.out_dir / "outflow.png")
            ctx.artifact("figure", "artifacts/outflow.png", "Radial gas velocity profile")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "gizmo_analysis_version": res["gizmo_analysis_version"],
        "redshift": res["redshift"],
        "sfr_10myr_msun_yr": res["sfr_10myr_msun_yr"],
        "eta_m_025rvir": res["eta_m_025rvir"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with gizmo_analysis directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight GIZMO/FIRE-2 lab run with gizmo_analysis directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['snapshot']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('SFR_10Myr =', res['sfr_10myr_msun_yr'], 'eta_M =', res['eta_m_025rvir'])\n"
    )
