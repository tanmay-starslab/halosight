#!/usr/bin/env python3
"""Cut a cubic galactic-disc patch of native gas cells from one public FIRE-2 z = 0 snapshot (GIZMO MFM, HDF5,
one or several files) and write a HaloSight real-cell ISM object: `gas.cgs1` (CGS1 v4), `manifest.json` and
`viz/` (tng50-viz/2, gzip-only L0 and L1 cubes, built by scripts/convert_starforge_ism.py).

Usage:
  python scripts/convert_fire2_ism.py RAW_CORE_DIR OUT_DIR --object-id ID --run m12i_res7100 \
      [--radius-kpc 8] [--side-kpc 4] --cite 2016ApJ...827L..23W

RAW_CORE_DIR mirrors https://users.flatironinstitute.org/~mgrudic/fire2_public_release/core/ and holds
<run>/output/snapdir_600/snapshot_600.*.hdf5 (or <run>/output/snapshot_600.hdf5) and <run>/track/host_coordinates.hdf5.

Units and field meanings: Wetzel et al. (2023), ApJS 265, 44, section "Snapshots", Wetzel et al. (2025),
arXiv:2508.06608 (MagneticField in gauss) and the GIZMO user guide (temperature from InternalEnergy).
  position      Coordinates * a / h minus the galaxy centre, rotated to the principal axes of its young stars (see
                find_host), axes 2 and 3 reversed together when needed so that the neutral gas spins about +z
  patch         cube of --side-kpc centred at (radius, 0, 0) in that disc frame; x is radial, y azimuthal, z vertical
  velocity      Velocities * sqrt(a) minus the stars' mean velocity, rotated, minus the patch's mass-weighted mean velocity
  nh_cm3        Density * X_H / m_p with X_H = 1 - Metallicity[:,0] - Metallicity[:,1]
  temp_k        (gamma - 1) u mu m_p / k_B, gamma = 5/3, mu = (1 + 4 y) / (1 + y + x_e), y = Y / (4 (1 - Y))
  z_zsun        Metallicity[:,0] / 0.0127, the solar value cgs-core multiplies back (Z_SOLAR_MASS_FRAC)
  x_hi          NeutralHydrogenAbundance: ALL neutral hydrogen, the release stores no molecular fraction
Cells are never resampled. Stars, dark matter and cosmic-ray energy are not carried.
"""

from __future__ import annotations

import argparse
import json
import re
import shlex
import sys
from pathlib import Path

import h5py
import numpy as np

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))
import convert_starforge_ism as sf  # noqa: E402
import hdf5_mmap_bridge as _bridge  # noqa: E402

DATA_URL = "https://users.flatironinstitute.org/~mgrudic/fire2_public_release"
HUB_URL = "https://flathub.flatironinstitute.org/fire"
TERMS_QUOTE = "We release FIRE-2 data under the Creative Commons BY 4.0 license."
LICENSE = "CC-BY-4.0"
SUITE = "FIRE-2"
Z_SUN = 0.0127  # cgs-core snapshot.rs Z_SOLAR_MASS_FRAC
K_B = 1.380649e-16
SPIN_RADIUS_KPC = 10.0
RELEASE_PAPERS = [
    "Wetzel, A., Hayward, C. C., Sanderson, R. E., et al. (2023), ApJS 265, 44, doi:10.3847/1538-4365/acb99a",
    "Wetzel, A., Samuel, J., Gandhi, P. J., et al. (2025), arXiv:2508.06608",
    "Hopkins, P. F. (2015), MNRAS 450, 53, doi:10.1093/mnras/stv195",
]
# Papers that introduced each run: Table 1 of Wetzel et al. (2023) and section "MHD+" of Wetzel et al. (2025).
PAPERS = {
    "2016ApJ...827L..23W": "Wetzel, A. R., Hopkins, P. F., Kim, J.-h., et al. (2016), ApJL 827, L23, doi:10.3847/2041-8205/827/2/L23",
    "2017MNRAS.471.1709G": "Garrison-Kimmel, S., Wetzel, A., Bullock, J. S., et al. (2017), MNRAS 471, 1709, doi:10.1093/mnras/stx1710",
    "2018MNRAS.480..800H": "Hopkins, P. F., Wetzel, A., Kereš, D., et al. (2018), MNRAS 480, 800, doi:10.1093/mnras/sty1690",
    "2018MNRAS.478..906C": "Chan, T. K., Kereš, D., Wetzel, A., et al. (2018), MNRAS 478, 906, doi:10.1093/mnras/sty1153",
    "2019MNRAS.490.4447W": "Wheeler, C., Hopkins, P. F., Pace, A. B., et al. (2019), MNRAS 490, 4447, doi:10.1093/mnras/stz2887",
    "2020MNRAS.492.3465H": "Hopkins, P. F., Chan, T. K., Garrison-Kimmel, S., et al. (2020), MNRAS 492, 3465, doi:10.1093/mnras/stz3321",
}
REQUIRED = ("Coordinates", "Velocities", "Masses", "Density", "InternalEnergy", "SmoothingLength", "Metallicity",
            "ElectronAbundance", "NeutralHydrogenAbundance")
USED = (*REQUIRED, "MagneticField")


def snapshot_files(core: Path, run: str, snapshot: int) -> list[Path]:
    out = core / run / "output"
    single = out / f"snapshot_{snapshot:03d}.hdf5"
    files = [single] if single.exists() else sorted(
        (out / f"snapdir_{snapshot:03d}").glob(f"snapshot_{snapshot:03d}.*.hdf5"), key=lambda p: int(p.name.split(".")[1]))
    if not files:
        raise FileNotFoundError(f"no snapshot {snapshot} below {out}")
    with h5py.File(files[0], "r") as f:
        want = int(f["Header"].attrs["NumFilesPerSnapshot"])
    if len(files) != want:
        raise ValueError(f"{run}: {len(files)} of {want} snapshot files present")
    return files


def find_host(files: list[Path]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Primary galaxy position [comoving kpc], velocity [km/s] and right-handed axes (rows: disc x, y, z) from the
    star particles, the way Wetzel et al. (2023) describe it: shrinking sphere, mean velocity of the stars within
    8 kpc, principal axes of the youngest quarter of the stars inside the radius holding 90% of the mass within 10 kpc.
    The release's own track/host_coordinates.hdf5 is only compared: for mhd/m12i_res7100 it misses the galaxy by Mpc."""
    x, v, m, born = [], [], [], []
    for p in files:
        with h5py.File(p, "r") as f:
            if "PartType4" not in f:
                continue
            a, h, g = float(f["Header"].attrs["Time"]), float(f["Header"].attrs["HubbleParam"]), f["PartType4"]
            x.append(g["Coordinates"][:].astype(np.float64) * a / h)
            v.append(g["Velocities"][:].astype(np.float64) * np.sqrt(a))
            m.append(g["Masses"][:].astype(np.float64))
            born.append(g["StellarFormationTime"][:].astype(np.float64))
    x, v, m, born = (np.concatenate(q) for q in (x, v, m, born))
    pos, rad = np.median(x, axis=0), 1000.0
    while rad > 0.01:
        s = ((x - pos) ** 2).sum(1) < rad**2
        if s.sum() < 32:
            break
        pos, rad = np.average(x[s], axis=0, weights=m[s]), rad * 0.5
    d2 = ((x - pos) ** 2).sum(1)
    s = d2 < 8.0**2
    vel = np.average(v[s], axis=0, weights=m[s])
    near = np.flatnonzero(d2 < 10.0**2)
    near = near[np.argsort(d2[near])]
    near = near[: np.searchsorted(np.cumsum(m[near]), 0.9 * m[near].sum()) + 1]
    young = near[born[near] >= np.percentile(born[near], 75.0)]
    d = x[young] - pos
    axes = np.linalg.eigh((m[young, None] * d).T @ d)[1].T[::-1]  # rows: longest, middle, shortest
    if np.linalg.det(axes) < 0:
        axes[1] *= -1.0
    return pos / a, vel, axes


def compare_release_host(path: Path, snapshot: int, pos: np.ndarray, vel: np.ndarray, rot: np.ndarray, a: float) -> dict:
    with h5py.File(path, "r") as f:
        p, v, q = (f[k][snapshot, 0].astype(np.float64) for k in ("host.position", "host.velocity", "host.rotation"))
    return {"offset_kpc": float(np.linalg.norm(p - pos) * a), "velocity_offset_kms": float(np.linalg.norm(v - vel)),
            "z_axis_angle_deg": float(np.degrees(np.arccos(min(1.0, abs(q[2] @ rot[2])))))}


def load_patch(files: list[Path], radius_kpc: float, half_kpc: float) -> dict:
    """Raw fields (float64, still in file units except positions and velocities) of the cells in the patch."""
    pos0, vel0, rot = find_host(files)
    parts, spin, n_total, mass_total = [], np.zeros(3), 0, 0.0
    reach = max(SPIN_RADIUS_KPC, np.sqrt(3.0) * half_kpc + radius_kpc)
    for p in files:
        with h5py.File(p, "r") as f:
            hdr, g = dict(f["Header"].attrs), f["PartType0"]
            missing = [k for k in REQUIRED if k not in g]
            if missing:
                raise ValueError(f"{p.name}: PartType0 lacks {missing}")
            a, h = float(hdr["Time"]), float(hdr["HubbleParam"])
            d = (g["Coordinates"][:].astype(np.float64) / h - pos0) * a
            mass = g["Masses"][:].astype(np.float64)
            n_total, mass_total = n_total + len(mass), mass_total + float(mass.sum())
            near = np.flatnonzero((d * d).sum(1) < reach**2)
            d = d[near] @ rot.T
            v = (g["Velocities"][:][near].astype(np.float64) * np.sqrt(a) - vel0) @ rot.T
            inner = (d * d).sum(1) < SPIN_RADIUS_KPC**2
            cold = inner & (g["NeutralHydrogenAbundance"][:][near] > 0.5)
            spin += (mass[near][cold, None] * np.cross(d[cold], v[cold])).sum(0)
            # both spin senses are kept until the total is known: the patch turned by 180 degrees about x is the same cube
            sel = np.all(np.abs(d - [radius_kpc, 0.0, 0.0]) <= half_kpc, axis=1)
            idx = near[sel]
            part = {k: g[k][:][idx].astype(np.float64) for k in USED if k in g and k not in ("Coordinates", "Velocities")}
            part["xyz"], part["vel"] = d[sel], v[sel]
            parts.append(part)
            fields = sorted(g)
    out = {k: np.concatenate([q[k] for q in parts]) for k in parts[0]}
    flipped = bool(spin[2] < 0)
    if flipped:
        turn = np.diag([1.0, -1.0, -1.0])
        rot, spin, out["xyz"], out["vel"] = turn @ rot, turn @ spin, out["xyz"] @ turn, out["vel"] @ turn
    if len(out["Masses"]) == 0:
        raise ValueError("the patch holds no cell")
    out.update({"hdr": hdr, "a": a, "h": h, "rot": rot, "pos0": pos0, "vel0": vel0, "flipped": flipped,
                "spin_tilt_deg": float(np.degrees(np.arccos(spin[2] / np.linalg.norm(spin)))), "n_total": n_total,
                "mass_total_msun": mass_total * 1.0e10 / h, "fields": fields})
    return out


def temperature(u_kms2: np.ndarray, helium: np.ndarray, x_e: np.ndarray) -> np.ndarray:
    y = helium / (4.0 * (1.0 - helium))
    return (2.0 / 3.0) * u_kms2 * 1.0e10 * (1.0 + 4.0 * y) / (1.0 + y + x_e) * sf.M_P_G / K_B


def convert(core: Path, out_dir: Path, object_id: str, run: str, cite: list[str], radius_kpc: float = 8.0, side_kpc: float = 4.0,
            snapshot: int = 600, luts: Path = sf.LUTS_DEFAULT, command: str = "", viz: bool = True) -> dict:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,63}", object_id):
        raise ValueError(f"object id {object_id!r} is not [A-Za-z][A-Za-z0-9_]{{1,63}}")
    half = 0.5 * side_kpc
    files, host_path = snapshot_files(core, run, snapshot), core / run / "track" / "host_coordinates.hdf5"
    r = load_patch(files, radius_kpc, half)
    a, h = r["a"], r["h"]
    host_check = compare_release_host(host_path, snapshot, r["pos0"], r["vel0"], r["rot"], a)
    mass = r["Masses"] * 1.0e10 / h
    rho = r["Density"] * 1.0e10 * h**2 / a**3 * sf.MSUN_G / sf.KPC_CM**3
    met = r["Metallicity"]
    x_h = 1.0 - met[:, 0] - met[:, 1]
    nh = rho * x_h / sf.M_P_G
    temp = temperature(r["InternalEnergy"], met[:, 1], r["ElectronAbundance"])
    bulk = np.average(r["vel"], axis=0, weights=mass)
    vel, xyz = r["vel"] - bulk, r["xyz"] - [radius_kpc, 0.0, 0.0]
    x_hi = np.clip(r["NeutralHydrogenAbundance"], sf.X_HI_FLOOR, 1.0)
    f4 = lambda v: np.ascontiguousarray(v, dtype="<f4")  # noqa: E731
    cols = {
        **{f"{c}_kpc": f4(xyz[:, i]) for i, c in enumerate("xyz")}, **{f"v{c}_kms": f4(vel[:, i]) for i, c in enumerate("xyz")},
        "nh_cm3": f4(nh), "temp_k": f4(temp), "z_zsun": f4(met[:, 0] / Z_SUN), "hsml_kpc": f4(r["SmoothingLength"] * a / h),
        "mass_msun": f4(mass), "x_hi": f4(x_hi),
    }
    has_b = "MagneticField" in r
    if has_b:
        bug = r["MagneticField"] @ r["rot"].T * 1.0e6
        cols.update({f"b{c}_ug": f4(bug[:, i]) for i, c in enumerate("xyz")})
    cols["ne_cm3"] = f4(r["ElectronAbundance"] * nh)
    num = len(mass)
    for name, arr in cols.items():
        if len(arr) != num or not np.isfinite(arr).all():
            raise ValueError(f"output column {name} has a wrong length or non-finite values")
    if min(cols[k].min() for k in ("nh_cm3", "temp_k", "hsml_kpc", "mass_msun")) <= 0:
        raise ValueError("non-positive density, temperature, kernel radius or mass in the patch")
    ident = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))
    meta = {"num_cells": num, "redshift": 0.0, "box_size_kpc": side_kpc, "center_kpc": (0.0, 0.0, 0.0), "rvir_kpc": half,
            "code_type": sf.SIMFORMAT_GIZMO, "periodic": False, "cosmology": None, "xhat": ident[0], "yhat": ident[1],
            "lhat": ident[2], "vsys_kms": (0.0, 0.0, 0.0), "file_to_local_basis": ident}
    out_dir.mkdir(parents=True, exist_ok=True)
    cgs1_path = out_dir / "gas.cgs1"
    with open(cgs1_path, "wb") as out:
        _bridge.write_cgs1(out, meta, cols)
    cgs1_sha = sf.sha256_file(cgs1_path)
    (out_dir / "gas.cgs1.sha256").write_text(f"{cgs1_sha}  gas.cgs1\n")
    vizm = sf.build_viz(out_dir / "viz", object_id, snapshot, half, cols, x_h, cgs1_sha, luts, suite=SUITE) if viz else None

    flags = _bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS | _bridge.CGS1_FLAG_NE | (_bridge.CGS1_FLAG_BFIELD if has_b else 0)
    m64 = cols["mass_msun"].astype(np.float64)

    def q5(v) -> dict:
        return dict(zip(("min", "p05", "median", "p95", "max"), sf._pct(np.asarray(v, dtype=np.float64), [0, 5, 50, 95, 100])))

    def source(p: Path) -> dict:
        rel = p.relative_to(core).as_posix()
        return {"path": rel, "url": f"{DATA_URL}/core/{rel}", "bytes": p.stat().st_size, "sha256": sf.sha256_file(p)}

    sources = [source(p) for p in files]
    stamp = r["hdr"].get("ReadMe", "")
    stamp = stamp.decode() if isinstance(stamp, bytes) else str(stamp)
    where = (f"centred {radius_kpc:g} kpc from the galaxy centre in the disc plane, on the longest principal axis of its young stars"
             if radius_kpc else "centred on the galaxy")
    manifest = {
        "schema": "halosight.cgs1_bundle/1", "family": "fire2",
        "regime": "galactic_disc_patch" if radius_kpc else "dwarf_galaxy_centre", "object_id": object_id,
        "source_repository": "FIRE-2 public data release at the Flatiron Institute", "doi": "10.3847/1538-4365/acb99a",
        "license": LICENSE,
        "license_statement": {"stated_licence": LICENSE, "terms_quote": TERMS_QUOTE, "terms_url": f"{DATA_URL}/README.txt",
                              "snapshot_header_readme": stamp,
                              "note": "snapshot_header_readme is the ReadMe attribute stored inside the snapshot file; it does not "
                                      "agree with the release README; both are quoted as found. Derived product hosted for "
                                      "HaloSight, removed on request"},
        "source_record_url": HUB_URL, "source_file_url": sources[0]["url"] if len(sources) == 1 else sources[0]["url"].rsplit("/", 1)[0] + "/",
        "source_files": sources, "source_bytes": sum(s["bytes"] for s in sources), "host_coordinates_file": source(host_path),
        "papers": [PAPERS[c] for c in cite] + RELEASE_PAPERS,
        "provenance": {
            "conversion_command": command, "converter": "scripts/convert_fire2_ism.py",
            "converter_sha256": sf.sha256_file(Path(__file__).resolve()),
            "cube_builder": "scripts/convert_starforge_ism.py", "cube_builder_sha256": sf.sha256_file(Path(sf.__file__).resolve()),
            "repo_commit": sf._repo_commit(), "documentation": f"{DATA_URL}/README.txt",
        },
        "selection": {
            "run": run, "snapshot_index": snapshot, "scale_factor": a, "hubble_param": h, "redshift": 0.0,
            "patch_type": "cube_cutout_of_native_cells_in_the_disc_frame", "patch_centre_disc_frame_kpc": [radius_kpc, 0.0, 0.0],
            "patch_side_kpc": side_kpc, "host_position_comoving_kpc": r["pos0"].tolist(), "host_velocity_kms": r["vel0"].tolist(),
            "disc_axes_rows": r["rot"].tolist(), "axes_2_3_reversed": r["flipped"], "release_host_coordinates_minus_ours": host_check, "neutral_gas_spin_tilt_from_z_deg": r["spin_tilt_deg"],
            "bulk_velocity_subtracted_kms": bulk.tolist(), "source_gas_cells": r["n_total"],
            "source_gas_mass_msun": r["mass_total_msun"], "cutout_gas_cells": num,
        },
        "cgs1": {"file": "gas.cgs1", "version": 4, "bytes": cgs1_path.stat().st_size, "sha256": cgs1_sha, "num_cells": num,
                 "code_id": sf.SIMFORMAT_GIZMO, "flags": flags, "order": "as in the snapshot files, file by file"},
        "physics_and_units": {
            "box_size_pc": side_kpc * 1.0e3, "hsml_kpc_median": float(np.median(cols["hsml_kpc"])),
            "cell_mass_msun_median": float(np.median(m64)), "solar_metal_mass_fraction_adopted": Z_SUN,
            "hydrogen_mass_fraction_mass_weighted": float(np.average(x_h, weights=m64)),
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": "Coordinates * a / h minus the galaxy centre found from the stars, rotated to the disc frame, minus the patch centre",
            "vx_kms, vy_kms, vz_kms": "Velocities * sqrt(a) minus the mean velocity of the stars within 8 kpc, rotated, minus the patch's mass-weighted mean velocity",
            "mass_msun": "Masses * 1e10 / h",
            "nh_cm3": "Density * 1e10 h^2 / a^3 Msun kpc^-3 * X_H / m_p, X_H = 1 - Metallicity[:,0] - Metallicity[:,1] per cell",
            "temp_k": "(gamma - 1) InternalEnergy mu m_p / k_B, gamma = 5/3, mu = (1 + 4 y) / (1 + y + ElectronAbundance), "
                      "y = Y / (4 (1 - Y)), Y = Metallicity[:,1] (GIZMO user guide)",
            "z_zsun": f"Metallicity[:,0] / {Z_SUN}",
            "hsml_kpc": "SmoothingLength * a / h (radius of compact support)",
            "x_hi": f"NeutralHydrogenAbundance (fraction of hydrogen that is neutral), floored at {sf.X_HI_FLOOR:g}",
            "ne_cm3": "ElectronAbundance * nh_cm3",
            **({"bx_ug, by_ug, bz_ug": "MagneticField [gauss] rotated to the disc frame, * 1e6"} if has_b else {}),
            "dropped": ", ".join(k for k in r["fields"] if k not in USED) + "; Metallicity columns 2 and up; all star and dark-matter particles",
        },
        "summary_stats": {
            "total_mass_msun": float(m64.sum()), "nh_cm3": q5(cols["nh_cm3"]), "temp_k": q5(cols["temp_k"]), "z_zsun": q5(cols["z_zsun"]),
            "speed_kms": q5(np.sqrt((vel**2).sum(1))), "hsml_kpc": q5(cols["hsml_kpc"]),
            **({"b_mag_ug": q5(np.sqrt((bug**2).sum(1)))} if has_b else {}),
            "x_hi_mass_weighted": float(np.average(cols["x_hi"].astype(np.float64), weights=m64)),
        },
        "caveats": [
            f"cubic {side_kpc:g} kpc cutout of native cells {where}; gas outside the cube is not in the bundle and the volume is not periodic",
            "gas only: star and dark-matter particles are not carried",
            "x_hi counts all neutral hydrogen, atomic and molecular: the release stores no molecular fraction, so H I columns through "
            "dense gas are upper limits",
            "temperature is computed from the stored internal energy with an atomic or ionised mean molecular weight; in molecular gas "
            "the true value would be higher by up to about a factor of two",
            "ion fractions other than H I are computed by HaloSight from n_H, T and Z, not taken from the run",
            f"the patch's mean motion ({bulk[0]:.1f}, {bulk[1]:.1f}, {bulk[2]:.1f}) km/s in the disc frame is subtracted; shear and "
            "turbulence are kept",
            *(["cosmic-ray energy (CosmicRayEnergy) is part of the run but not of the bundle"] if "CosmicRayEnergy" in r["fields"] else []),
        ],
        "viz": ({"manifest": "viz/manifest_v2.json", "levels": vizm["gas"]["levels"], "n": sf.N_GRID,
                 "fields": list(vizm["gas"]["fields"])} if vizm else None),
        "galaxy_compat": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id, "center_kpc": [0.0, 0.0, 0.0],
                          "R200c_kpc": half, "xhat": list(ident[0]), "yhat": list(ident[1]), "Lhat": list(ident[2]),
                          "SubhaloVel_kms": [0.0, 0.0, 0.0]},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False, ensure_ascii=False) + "\n")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("core", type=Path, help="local mirror of the release's core/ directory")
    ap.add_argument("out_dir", type=Path)
    ap.add_argument("--object-id", required=True)
    ap.add_argument("--run", required=True, help="run directory below core/, for example mhd/m12i_res7100")
    ap.add_argument("--snapshot", type=int, default=600)
    ap.add_argument("--radius-kpc", type=float, default=8.0, help="distance of the patch centre from the galaxy centre (0: centre)")
    ap.add_argument("--side-kpc", type=float, default=4.0)
    ap.add_argument("--cite", nargs="+", required=True, choices=sorted(PAPERS), help="papers that introduced the run")
    ap.add_argument("--luts", type=Path, default=sf.LUTS_DEFAULT)
    args = ap.parse_args(argv)
    command = "python scripts/convert_fire2_ism.py " + " ".join(shlex.quote(x) for x in (argv or sys.argv[1:]))
    man = convert(args.core, args.out_dir, args.object_id, args.run, args.cite, args.radius_kpc, args.side_kpc, args.snapshot,
                  args.luts, command)
    print(json.dumps({"object_id": man["object_id"], "num_cells": man["cgs1"]["num_cells"], "bytes": man["cgs1"]["bytes"],
                      "spin_tilt_deg": man["selection"]["neutral_gas_spin_tilt_from_z_deg"],
                      "bulk_kms": man["selection"]["bulk_velocity_subtracted_kms"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
