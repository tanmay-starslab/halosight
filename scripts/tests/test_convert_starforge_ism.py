"""Converter check on a tiny synthetic GIZMO-style snapshot (no STARFORGE data needed)."""
import gzip
import importlib.util
import json
import struct
import sys
from pathlib import Path

import h5py
import numpy as np

SCRIPTS = Path(__file__).resolve().parents[1]
CGS1_HEADER = struct.Struct("<4sIQddddddII")
UL, UM, UV = 3.09e18, 1.99e33, 100.0


def _load():
    sys.path.insert(0, str(SCRIPTS))
    spec = importlib.util.spec_from_file_location("convert_starforge_ism", SCRIPTS / "convert_starforge_ism.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write_snapshot(path: Path, n: int, box: float, rng) -> dict:
    d = {
        "Coordinates": rng.uniform(0.0, box, (n, 3)),
        "Velocities": rng.normal(0.0, 2.0e3, (n, 3)).astype("f4"),
        "Masses": rng.uniform(0.5, 1.5, n).astype("f4") * 1e-2,
        "Density": (10.0 ** rng.uniform(-1, 3, n)).astype("f4"),
        "Temperature": (10.0 ** rng.uniform(1, 4, n)).astype("f4"),
        "SmoothingLength": rng.uniform(0.2, 3.0, n).astype("f4"),
        "NeutralHydrogenAbundance": rng.uniform(0.0, 1.0, n).astype("f4"),
        "MolecularMassFraction": rng.uniform(0.0, 1.0, n).astype("f4"),
        "ElectronAbundance": rng.uniform(0.0, 1.2, n).astype("f4"),
        "MagneticField": rng.normal(0.0, 1e-9, (n, 3)).astype("f4"),
        "Potential": np.zeros(n, "f4"),
    }
    met = np.zeros((n, 14), "f4")
    met[:, 0], met[:, 1] = 0.0142 * rng.uniform(0.5, 2.0, n), 0.27
    d["Metallicity"] = met
    d["MolecularMassFraction"][::7] = 1.0  # fully molecular cells: x_hi must not be stored as 0
    with h5py.File(path, "w") as f:
        h = f.create_group("Header").attrs
        for k, v in (("UnitLength_In_CGS", UL), ("UnitMass_In_CGS", UM), ("UnitVelocity_In_CGS", UV), ("Time", 2.0e-3),
                     ("BoxSize", box), ("ComovingIntegrationOn", 0), ("NumFilesPerSnapshot", 1), ("GIZMO_version", 2022)):
            h[k] = v
        h["Metals_Atomic_Number_Or_Key"] = np.array([0, 2, 6, 7, 8, 10, 12, 14, 16, 20, 26, -3, -3, -3])
        h["Solar_Abundances_Adopted"] = np.array([0.0142, 0.2703] + [0.0] * 12)
        g = f.create_group("PartType0")
        for k, v in d.items():
            g[k] = v
        f.create_group("PartType5")["Masses"] = np.array([1.0, 2.0], "f4")
    return d


def test_convert_cutout(tmp_path: Path) -> None:
    conv = _load()
    rng = np.random.default_rng(11)
    n, box, side = 4000, 40.0, 20.0
    snap = tmp_path / "snapshot_0123.hdf5"
    d = _write_snapshot(snap, n, box, rng)
    params = tmp_path / "params.txt"
    params.write_text("UnitLength_in_cm 3.09e+18 % pc\nUnitMass_in_g 1.99e+33\nUnitVelocity_in_cm_per_s 1.00e+02\n"
                      "UnitMagneticField_in_gauss  1.00e+04   % should be 1 Tesla\n")
    luts = tmp_path / "luts.json"
    luts.write_text("{}")
    out = tmp_path / "obj"
    man = conv.convert(snap, out, "sf_test", params, side, source_rel="STARFORGE_v1.2/M/run_42/output/snapshot_0123.hdf5",
                       luts=luts, command="test")

    code_kpc = UL / conv.KPC_CM
    rel = (d["Coordinates"] - box / 2) * code_kpc
    sel = np.all(np.abs(rel) <= side * 0.5e-3, axis=1)
    num = int(sel.sum())
    raw = (out / "gas.cgs1").read_bytes()
    magic, version, ncell, _z, boxk, *_c, rvir, code, flags = CGS1_HEADER.unpack(raw[:72])
    assert (magic, version, ncell, code) == (b"CGS1", 4, num, 2) and flags & 3 == 3
    assert boxk == side * 1e-3 and rvir == side * 0.5e-3
    c = np.frombuffer(raw, dtype="<f4", count=16 * num, offset=72).reshape(16, num).astype(np.float64)
    xh = 1.0 - d["Metallicity"][sel, 0].astype(np.float64) - 0.27
    rho = d["Density"][sel].astype(np.float64) * UM / UL**3
    f4 = lambda a: np.asarray(a, dtype="<f4").astype(np.float64)  # noqa: E731
    np.testing.assert_allclose(c[0], f4(rel[sel, 0]), rtol=3e-7)
    np.testing.assert_allclose(c[3], f4(d["Velocities"][sel, 0].astype(np.float64) * 1e-3), rtol=3e-7)  # m/s -> km/s
    np.testing.assert_allclose(c[6], f4(rho * xh / conv.M_P_G), rtol=3e-7)
    np.testing.assert_allclose(c[7], d["Temperature"][sel].astype(np.float64), rtol=3e-7)
    np.testing.assert_allclose(c[8], f4(d["Metallicity"][sel, 0].astype(np.float64) / 0.0142), rtol=3e-7)
    np.testing.assert_allclose(c[9], f4(d["SmoothingLength"][sel].astype(np.float64) * code_kpc), rtol=3e-7)
    np.testing.assert_allclose(c[10], f4(d["Masses"][sel].astype(np.float64) * UM / conv.MSUN_G), rtol=3e-7)
    np.testing.assert_allclose(c[11], f4(np.maximum(d["NeutralHydrogenAbundance"][sel].astype(np.float64)
                                                      * (1.0 - d["MolecularMassFraction"][sel].astype(np.float64)), 1e-20)), rtol=3e-7)
    assert c[11].min() > 0.0 and man["summary_stats"]["x_hi_floored_cells"] >= int(sel[::7].sum())
    np.testing.assert_allclose(c[12], f4(d["MagneticField"][sel, 0].astype(np.float64) * 1e10), rtol=3e-7)  # tesla -> uG
    np.testing.assert_allclose(c[15], f4(d["ElectronAbundance"][sel].astype(np.float64) * rho * xh / conv.M_P_G), rtol=3e-7)

    assert man["license"] == conv.LICENSE and man["license_statement"]["stated_licence"] is None
    assert man["selection"]["snapshot_index"] == 123 and man["selection"]["run"] == "run_42"
    assert man["selection"]["source_sink_particles"] == 2
    assert abs(man["selection"]["time_myr"] / (2.0e-3 * UL / UV / conv.MYR_S) - 1) < 1e-12
    assert str(tmp_path) not in json.dumps(man)

    viz = json.loads((out / "viz" / "manifest_v2.json").read_text())
    assert viz["gas"]["levels"] == ["L0", "L1"] and list(viz["gas"]["fields"]) == ["nH", "T", "vx", "vy", "vz", "Bmag"]
    assert viz["levels"]["L1"]["half_kpc"] * 4 == viz["levels"]["L0"]["half_kpc"] == side * 0.5e-3
    for lv in ("L0", "L1"):
        e = viz["gas"]["fields"]["nH"]["cubes"][lv]
        q = np.frombuffer(gzip.decompress((out / "viz" / e["gz"]["path"]).read_bytes()), dtype=np.uint8)
        assert q.size == 128**3 == e["raw_bytes"]
        assert e["stats"]["clamp_high_count"] == 0 and abs(e["deposit"]["mass_rel_err_u8_vs_inbox"] - e["deposit"]["mass_rel_err_raw_vs_inbox"]) < 0.02
    dep = viz["gas"]["fields"]["nH"]["cubes"]["L0"]["deposit"]
    assert abs(dep["mass_rel_err_raw_vs_inbox"]) < 0.2  # kernels cross the faces of a small box both ways

    whole = conv.convert(snap, tmp_path / "whole", "sf_whole", params, luts=luts, viz=False)
    assert whole["cgs1"]["num_cells"] == n and whole["selection"]["patch_type"] == "whole_simulation_box"
    assert abs(whole["physics_and_units"]["box_size_pc"] / (box * UL / conv.PC_CM) - 1) < 1e-12
    assert abs(whole["summary_stats"]["total_mass_msun"] / (d["Masses"].astype(np.float64).sum() * UM / conv.MSUN_G) - 1) < 1e-6


def test_deposit_conserves_mass_and_matches_levels() -> None:
    conv = _load()
    rng = np.random.default_rng(3)
    n, half = 3000, 1.0
    pos = rng.normal(0.0, 0.12, (n, 3))  # far from the faces: nothing leaves either cube's parent
    h = 10.0 ** rng.uniform(-2.2, -0.4, n)  # from below one voxel to wider than K_MAX voxels of the fine level
    vals = np.stack([rng.uniform(1, 2, n), rng.uniform(1, 2, n)])
    l0, s0 = conv.deposit(pos, h, vals, half, 64)
    l1, s1 = conv.deposit(pos, h, vals, half / 4, 64)
    assert s1["n_coarse"] > 0
    np.testing.assert_allclose(l0.sum(axis=(1, 2, 3)), vals.sum(axis=1), rtol=1e-9)
    # one cell far inside: its whole kernel lands on the right voxels, [k, j, i] order
    one, _ = conv.deposit(np.array([[0.30, -0.20, 0.10]]), np.array([0.05]), np.ones((1, 1)), half, 64)
    k, j, i = np.unravel_index(np.argmax(one[0]), one[0].shape)
    assert (i, j, k) == (int((0.30 + 1) * 32), int((-0.20 + 1) * 32), int((0.10 + 1) * 32))
    assert abs(one.sum() - 1.0) < 1e-12
