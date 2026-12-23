"""Converter check on a tiny synthetic two-file FIRE-2-style snapshot (no FIRE data needed)."""
import importlib.util
import json
import struct
import sys
from pathlib import Path

import h5py
import numpy as np

SCRIPTS = Path(__file__).resolve().parents[1]
H = 0.702


def _load():
    sys.path.insert(0, str(SCRIPTS))
    spec = importlib.util.spec_from_file_location("convert_fire2_ism", SCRIPTS / "convert_fire2_ism.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _rotation(rng):
    q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
    return q * np.sign(np.linalg.det(q))


def test_disc_frame_units_and_optional_b(tmp_path):
    conv, rng = _load(), np.random.default_rng(5)
    centre, vhost, rot = np.array([41802.0, 44155.0, 46273.0]), np.array([-52.0, 75.0, 97.0]), _rotation(rng)
    n = 6000
    disc = np.column_stack([rng.uniform(-11, 11, (n, 2)), rng.normal(0, 0.3, n)])  # disc frame, kpc
    rad = np.hypot(disc[:, 0], disc[:, 1])
    # spins about MINUS z of the stored axes: the converter must turn the frame over
    vdisc = 200.0 * np.column_stack([disc[:, 1], -disc[:, 0], 0 * rad]) / rad[:, None]
    bamp = rng.uniform(0.5, 2.0, n)
    bdisc = np.outer(bamp, [1e-6, 2e-6, 3e-6])
    met = np.zeros((n, 11))
    met[:, 0], met[:, 1] = 0.02, 0.28
    u, xe = 10 ** rng.uniform(1, 4, n), rng.uniform(0, 1.1, n)
    data = {"Coordinates": (disc @ rot + centre) * H, "Velocities": (vdisc @ rot + vhost).astype("f4"),
            "Masses": np.full(n, 7100 * H / 1e10, "f4"), "Density": (10 ** rng.uniform(-6, -2, n)).astype("f4"),
            "InternalEnergy": u.astype("f4"), "SmoothingLength": np.full(n, 0.3, "f4"), "Metallicity": met.astype("f4"),
            "ElectronAbundance": xe.astype("f4"), "NeutralHydrogenAbundance": rng.uniform(0, 1, n).astype("f4"),
            "MagneticField": (bdisc @ rot).astype("f4")}
    # stars: a disc with distinct axes, longest along x, plus older ones; the stored host file is wrong on purpose
    ns = 20000
    sdisc = rng.normal(size=(ns, 3)) * [3.0, 2.0, 0.2]
    sdisc -= sdisc.mean(0)
    stars = {"Coordinates": (sdisc @ rot + centre) * H, "Velocities": np.tile(vhost, (ns, 1)).astype("f4"),
             "Masses": np.full(ns, 1e-7, "f4"), "StellarFormationTime": rng.uniform(0, 1, ns).astype("f4")}
    luts = tmp_path / "luts.json"
    luts.write_text("{}")
    for run, with_b in (("mhd/toy", True), ("toy", False)):
        (tmp_path / run / "output/snapdir_600").mkdir(parents=True)
        (tmp_path / run / "track").mkdir()
        with h5py.File(tmp_path / run / "track/host_coordinates.hdf5", "w") as f:
            for k, v in (("position", centre + 4000.0), ("velocity", vhost), ("rotation", rot)):
                f[f"host.{k}"] = np.broadcast_to(v.astype("f8"), (601, 1, *v.shape))
        for i, s in enumerate((slice(0, 2500), slice(2500, n))):
            with h5py.File(tmp_path / run / f"output/snapdir_600/snapshot_600.{i}.hdf5", "w") as f:
                f.create_group("Header").attrs.update({"Time": 1.0, "HubbleParam": H, "NumFilesPerSnapshot": 2, "ReadMe": "stamp"})
                for k, v in stars.items():
                    f[f"PartType4/{k}"] = v[i::2]
                for k, v in data.items():
                    if with_b or k != "MagneticField":
                        f[f"PartType0/{k}"] = v[s]
        man = conv.convert(tmp_path, tmp_path / "out" / run, "fire2_toy", run, ["2020MNRAS.492.3465H"], luts=luts)
        frame, origin = (np.array(man["selection"][k]) for k in ("disc_axes_rows", "host_position_comoving_kpc"))
        xyz = (disc @ rot + centre - origin) @ frame.T - [8, 0, 0]
        sel = np.all(np.abs(xyz) <= 2, axis=1)
        raw = (tmp_path / "out" / run / "gas.cgs1").read_bytes()
        ncol, num = 16 if with_b else 13, int(sel.sum())
        assert struct.unpack("<4sIQ", raw[:16]) == (b"CGS1", 4, num)
        c = np.frombuffer(raw, "<f4", ncol * num, 72).reshape(ncol, num).astype(float)
        np.testing.assert_allclose(c[:3].T, xyz[sel], atol=1e-5)
        v = vdisc[sel] @ rot @ frame.T
        np.testing.assert_allclose(c[3:6].T, v - v.mean(0), atol=2e-2)
        assert man["selection"]["release_host_coordinates_minus_ours"]["offset_kpc"] > 6000
        axes = np.array(man["selection"]["disc_axes_rows"])
        np.testing.assert_allclose(np.abs(np.diag(axes @ rot.T)), 1.0, atol=2e-2)
        np.testing.assert_allclose(man["selection"]["host_position_comoving_kpc"], centre, atol=0.5)
        assert axes[2] @ rot[2] < -0.99  # turned over: the gas spins about minus the stored z
        assert man["selection"]["bulk_velocity_subtracted_kms"][1] > 150
        y = 0.28 / (4 * 0.72)
        temp = (2 / 3) * u[sel] * 1e10 * (1 + 4 * y) / (1 + y + xe[sel]) * 1.67262192369e-24 / 1.380649e-16
        np.testing.assert_allclose(c[7], temp, rtol=1e-6)
        rho = data["Density"][sel].astype(float) * 1e10 * H**2 * 1.988409870698051e33 / 3.0856775814913673e21**3
        np.testing.assert_allclose(c[6], rho * 0.70 / 1.67262192369e-24, rtol=1e-6)
        np.testing.assert_allclose(c[10], 7100, rtol=1e-6)
        np.testing.assert_allclose(c[9], 0.3 / H, rtol=1e-6)
        if with_b:
            np.testing.assert_allclose(c[12:15].T, bdisc[sel] @ rot @ frame.T * 1e6, atol=1e-5)
        assert man["cgs1"]["flags"] & 1 == int(with_b)
        assert ("Bmag" in man["viz"]["fields"]) is with_b
        assert man["license_statement"]["snapshot_header_readme"] == "stamp" and len(man["source_files"]) == 2
        assert str(tmp_path) not in json.dumps(man)
