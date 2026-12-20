"""AREPO / IllustrisTNG lab adapter wrapping illustris_python.

`compute` is the whole science path and imports only stdlib, numpy, h5py, and illustris_python.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(h5_path, opt, log=print):
    """Inspect an IllustrisTNG/AREPO HDF5 snapshot or groupcat via illustris_python."""
    import importlib.metadata as meta
    import math
    import shutil
    import tempfile
    from pathlib import Path
    import numpy as np

    try:
        import h5py
        import illustris_python as il
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'illustris_python' (or 'h5py'). "
            "Install the 'cgm' managed environment (or run: pip install illustris_python h5py)."
        ) from exc

    try:
        il_version = meta.version("illustris-python")
    except Exception:
        il_version = str(getattr(il, "__version__", "installed"))

    p = Path(h5_path)
    if not p.is_file():
        raise ValueError(f"HDF5 dataset not found: {p}")
    with p.open("rb") as fh:
        if fh.read(8) != b"\x89HDF\r\n\x1a\n":
            raise ValueError(f"{p.name} is not a valid HDF5 file (missing HDF5 magic bytes)")

    with h5py.File(p, "r") as h5:
        top_keys = set(h5.keys())
        if "Header" not in top_keys:
            raise ValueError(f"{p.name} has no /Header group; expected an AREPO/IllustrisTNG HDF5 file")
        is_groupcat = "Subhalo" in top_keys or "Group" in top_keys
        has_particles = any(k.startswith("PartType") for k in top_keys)
        if not (is_groupcat or has_particles):
            raise ValueError(
                f"{p.name} has neither /Subhalo, /Group, nor /PartType* groups (found: {sorted(top_keys)})"
            )
        hdr_attrs = dict(h5["Header"].attrs)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    snap_num = int(opt["snap_num"])
    dataset_kind = "groupcat" if is_groupcat else "snapshot"
    redshift = None
    box_ckpc_h = None
    hubble = None
    n_gas_cells = 0
    n_dm_particles = 0
    n_star_particles = 0
    n_subhalos = 0
    n_fof_groups = 0
    total_gas_mass_msun = None
    total_star_mass_msun = None
    log10_m200_max_msun = None
    log10_mstar_max_msun = None
    log10_mbh_max_msun = None

    with tempfile.TemporaryDirectory(prefix="halosight_tng_") as tmp_dir:
        tmp_root = Path(tmp_dir)
        if is_groupcat:
            gdir = tmp_root / f"groups_{snap_num:03d}"
            gdir.mkdir(parents=True, exist_ok=True)
            link_path = gdir / f"fof_subhalo_tab_{snap_num:03d}.0.hdf5"
        else:
            sdir = tmp_root / f"snapdir_{snap_num:03d}"
            sdir.mkdir(parents=True, exist_ok=True)
            link_path = sdir / f"snap_{snap_num:03d}.0.hdf5"
        try:
            link_path.symlink_to(p.resolve())
        except OSError:
            shutil.copy2(p, link_path)

        if is_groupcat:
            hdr = il.groupcat.loadHeader(str(tmp_root), snap_num)
            redshift = fin(hdr.get("Redshift"))
            box_ckpc_h = fin(hdr.get("BoxSize"))
            hubble = fin(hdr.get("HubbleParam")) or 0.6774
            n_subhalos = int(hdr.get("Nsubgroups_Total", hdr.get("Nsubgroups_ThisFile", 0)) or 0)
            n_fof_groups = int(hdr.get("Ngroups_Total", hdr.get("Ngroups_ThisFile", 0)) or 0)
            unit_msun = 1.0e10 / max(hubble, 1e-3)
            if n_fof_groups > 0:
                try:
                    halos = il.groupcat.loadHalos(str(tmp_root), snap_num, fields=["Group_M_Crit200"])
                    arr = np.asarray(halos, dtype=float)
                    pos = arr[np.isfinite(arr) & (arr > 0.0)]
                    if pos.size > 0:
                        log10_m200_max_msun = fin(math.log10(float(np.max(pos)) * unit_msun))
                except Exception:
                    pass
            if n_subhalos > 0:
                try:
                    subs = il.groupcat.loadSubhalos(
                        str(tmp_root), snap_num, fields=["SubhaloMassType", "SubhaloBHMass"]
                    )
                    if isinstance(subs, dict):
                        mtype = np.asarray(subs.get("SubhaloMassType", []), dtype=float)
                        if mtype.ndim == 2 and mtype.shape[1] > 4 and mtype.shape[0] > 0:
                            mstar_max = float(np.max(mtype[:, 4])) * unit_msun
                            if mstar_max > 0.0:
                                log10_mstar_max_msun = fin(math.log10(mstar_max))
                        bh = np.asarray(subs.get("SubhaloBHMass", []), dtype=float)
                        if bh.size > 0:
                            mbh_max = float(np.max(bh)) * unit_msun
                            if mbh_max > 0.0:
                                log10_mbh_max_msun = fin(math.log10(mbh_max))
                except Exception:
                    pass
        else:
            redshift = fin(hdr_attrs.get("Redshift"))
            box_ckpc_h = fin(hdr_attrs.get("BoxSize"))
            hubble = fin(hdr_attrs.get("HubbleParam")) or 0.6774
            p_nums = hdr_attrs.get("NumPart_ThisFile", hdr_attrs.get("NumPart_Total"))
            if p_nums is not None:
                n_gas_cells = int(p_nums[0]) if len(p_nums) > 0 else 0
                n_dm_particles = int(p_nums[1]) if len(p_nums) > 1 else 0
                n_star_particles = int(p_nums[4]) if len(p_nums) > 4 else 0
            unit_msun = 1.0e10 / max(hubble, 1e-3)
            if n_gas_cells > 0 and "PartType0" in top_keys:
                masses = il.snapshot.loadSubset(str(tmp_root), snap_num, "gas", fields=["Masses"])
                arr = np.asarray(masses, dtype=float)
                if arr.size > 0:
                    total_gas_mass_msun = fin(float(np.nansum(arr)) * unit_msun)
            if n_star_particles > 0 and "PartType4" in top_keys:
                try:
                    smasses = il.snapshot.loadSubset(str(tmp_root), snap_num, "stars", fields=["Masses"])
                    sarr = np.asarray(smasses, dtype=float)
                    if sarr.size > 0:
                        total_star_mass_msun = fin(float(np.nansum(sarr)) * unit_msun)
                except Exception:
                    pass

    log(f"illustris_python {il_version}: inspected {dataset_kind} ({p.name}), z={redshift}")
    return {
        "illustris_python_version": il_version,
        "dataset_kind": dataset_kind,
        "snap_num": snap_num,
        "redshift": redshift,
        "box_size_ckpc_h": box_ckpc_h,
        "hubble_param": hubble,
        "n_gas_cells": n_gas_cells,
        "n_dm_particles": n_dm_particles,
        "n_star_particles": n_star_particles,
        "n_subhalos": n_subhalos,
        "n_fof_groups": n_fof_groups,
        "total_gas_mass_msun": total_gas_mass_msun,
        "total_star_mass_msun": total_star_mass_msun,
        "log10_m200_max_msun": log10_m200_max_msun,
        "log10_mstar_max_msun": log10_mstar_max_msun,
        "log10_mbh_max_msun": log10_mbh_max_msun,
    }


def _figure(h5_path, res, png_path):
    """Plot gas cell spatial projection or FoF halo mass distribution."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import h5py
    import numpy as np

    fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=120)
    with h5py.File(h5_path, "r") as h5:
        if "PartType0" in h5 and "Coordinates" in h5["PartType0"]:
            coords = np.asarray(h5["PartType0"]["Coordinates"][:10000], dtype=float)
            ax.scatter(coords[:, 0], coords[:, 1], s=14, alpha=0.75, color="#1f77b4", label="Gas cells")
            if "PartType4" in h5 and "Coordinates" in h5["PartType4"]:
                scoords = np.asarray(h5["PartType4"]["Coordinates"][:5000], dtype=float)
                ax.scatter(scoords[:, 0], scoords[:, 1], s=18, marker="*", color="#d95f02", label="Stars")
            ax.set_xlabel("x (ckpc/h)")
            ax.set_ylabel("y (ckpc/h)")
            ax.legend(frameon=False, fontsize=8)
        elif "Group" in h5 and "Group_M_Crit200" in h5["Group"]:
            m200 = np.asarray(h5["Group"]["Group_M_Crit200"][:], dtype=float)
            pos = m200[m200 > 0]
            if pos.size > 0:
                unit = 1.0e10 / max(res.get("hubble_param") or 0.6774, 1e-3)
                ax.hist(np.log10(pos * unit), bins=min(20, max(5, pos.size)), color="#1f77b4", alpha=0.85)
            ax.set_xlabel(r"$\log_{10}(M_{200c}/M_\odot)$")
            ax.set_ylabel("Count")
        else:
            ax.text(0.5, 0.5, f"TNG {res['dataset_kind']} (z={res['redshift']})", ha="center", va="center")
    ax.set_title(f"IllustrisTNG {res['dataset_kind']} (z={res['redshift']})")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def inspect_tng(ctx, inputs, options):
    ctx.progress(None, "inspecting HDF5 dataset with illustris_python")
    res = compute(inputs["dataset"], options, log=ctx.log)
    ctx.engine("read HDF5 snapshot/groupcat", "illustris-python", res["illustris_python_version"],
               module="illustris_python")
    ctx.progress(0.7, "writing results")

    cols = [
        {"id": "dataset_kind", "label": "Kind"},
        {"id": "redshift", "label": "Redshift"},
        {"id": "box_size_ckpc_h", "label": "Box", "unit": "ckpc/h"},
        {"id": "n_gas_cells", "label": "Gas cells"},
        {"id": "n_star_particles", "label": "Stars"},
        {"id": "n_subhalos", "label": "Subhalos"},
        {"id": "total_gas_mass_msun", "label": "Gas mass", "unit": "Msun"},
    ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "AREPO / IllustrisTNG summary")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting overview")
        try:
            _figure(inputs["dataset"], res, ctx.out_dir / "overview.png")
            ctx.artifact("figure", "artifacts/overview.png", "IllustrisTNG dataset overview")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "illustris_python_version": res["illustris_python_version"],
        "dataset_kind": res["dataset_kind"],
        "redshift": res["redshift"],
        "n_gas_cells": res["n_gas_cells"],
        "n_subhalos": res["n_subhalos"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with illustris_python directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight AREPO/IllustrisTNG lab run with illustris_python directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['dataset']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print(res['dataset_kind'], 'z =', res['redshift'], 'gas =', res['n_gas_cells'])\n"
    )
