"""Which object a local snapshot opens on, and what a load refuses or reports before it reads.

A zoom with a main galaxy (most stars) and a gas-rich dwarf (more dense gas) 2 Mpc away, as in the FIRE m12i
sample: every crop and cell budget must open on the same galaxy, from the same side.
"""

import json
import struct
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import hdf5_mmap_bridge as bridge  # noqa: E402

MAIN = np.array([42000.0, 44000.0, 46000.0])
DWARF = MAIN + np.array([-900.0, 1700.0, -100.0])
SPIN = np.array([1.0, 2.0, 2.0]) / 3.0


def _disc(rng, n, centre, spin, r_max=20.0):
    x_axis = np.cross(spin, [0.0, 0.0, 1.0])
    x_axis /= np.linalg.norm(x_axis)
    y_axis = np.cross(spin, x_axis)
    r, phi = r_max * np.sqrt(rng.random(n)), rng.random(n) * 2 * np.pi
    pos = centre + r[:, None] * (np.cos(phi)[:, None] * x_axis + np.sin(phi)[:, None] * y_axis)
    pos += rng.normal(0.0, 0.5, (n, 3))
    return pos, 200.0 * np.cross(spin, (pos - centre) / np.maximum(r, 1.0)[:, None])


@pytest.fixture
def zoom(tmp_path):
    rng = np.random.default_rng(8)
    main, v_main = _disc(rng, 3000, MAIN, SPIN)
    dwarf, v_dwarf = _disc(rng, 6000, DWARF, np.array([0.0, 0.6, 0.8]), r_max=8.0)
    diffuse = MAIN + rng.uniform(-2500.0, 2500.0, (6000, 3))
    pos = np.vstack([main, dwarf, diffuse])
    vel = np.vstack([v_main, v_dwarf, np.zeros((6000, 3))])
    # The dwarf holds most of the dense gas; the densest single cell is there too.
    rho = np.concatenate([np.full(3000, 1e-3), np.full(6000, 3e-3), np.full(6000, 1e-9)]) * rng.uniform(0.9, 1.1, 15000)
    order = rng.permutation(15000)
    path = tmp_path / "snapshot_600.hdf5"
    with h5py.File(path, "w") as f:
        hd = f.create_group("Header").attrs
        hd["NumPart_ThisFile"] = hd["NumPart_Total"] = [15000, 0, 0, 0, 5000, 0]
        hd["NumFilesPerSnapshot"], hd["MassTable"] = 1, [0.0] * 6
        hd["BoxSize"], hd["HubbleParam"], hd["Time"], hd["Redshift"] = 85000.0, 1.0, 1.0, 0.0
        hd["Omega0"], hd["OmegaLambda"] = 0.3, 0.7
        g = f.create_group("PartType0")
        g["Coordinates"], g["Velocities"] = pos[order], vel[order]
        g["Density"], g["Masses"] = rho[order], np.full(15000, 1e-4)
        g["InternalEnergy"] = np.full(15000, 1e3)
        s = f.create_group("PartType4")
        s["Coordinates"] = np.vstack([MAIN + rng.normal(0, 3.0, (4500, 3)), DWARF + rng.normal(0, 2.0, (500, 3))])
        s["Masses"], s["Velocities"] = np.full(5000, 1e-3), np.zeros((5000, 3))
    return path


CROPS = [{}, {"radius_kpc": 250.0}, {"radius_kpc": 500.0}, {"max_cells": 3000}, {"radius_kpc": 500.0, "max_cells": 1500}]


def test_every_crop_and_budget_opens_on_the_main_galaxy(zoom):
    centres = []
    for kw in CROPS:
        meta, _, _, stats = bridge.load_parttype0_multifile(str(zoom), **kw)
        assert stats["center_source"] == "galaxy with the most stars", kw
        centres.append(meta["center_kpc"])
    assert np.ptp(np.array(centres), axis=0).max() == 0.0, "the centre must not depend on the crop"
    assert np.linalg.norm(np.array(centres[0]) - MAIN) < 3.0


def test_a_thinned_load_is_seen_from_the_same_side(zoom):
    crops = [*CROPS, {"max_cells": 150}]  # a handful of cells inside 30 kpc
    axes = [np.array(bridge.load_parttype0_multifile(str(zoom), **kw)[0]["file_to_local_basis"][2]) for kw in crops]
    assert abs(axes[0] @ SPIN) > 0.99
    for axis in axes[1:]:
        assert np.degrees(np.arccos(min(1.0, axis @ axes[0]))) < 0.5


def test_a_typed_centre_and_a_group_catalogue_win_over_the_guess(zoom):
    meta, *_, stats = bridge.load_parttype0_multifile(str(zoom), center_kpc=tuple(DWARF), radius_kpc=100.0)
    assert stats["center_source"] == "typed" and meta["center_kpc"] == pytest.approx(tuple(DWARF))

    with h5py.File(zoom.parent / "fof_subhalo_tab_600.hdf5", "w") as f:
        hd = f.create_group("Header").attrs
        hd["Redshift"], hd["Ngroups_Total"], hd["Nsubgroups_Total"] = 0.0, 2, 0
        f["Group/GroupPos"], f["Group/GroupMass"] = np.array([MAIN, DWARF]), np.array([1.0, 5.0])
    meta, *_, stats = bridge.load_parttype0_multifile(str(zoom))
    assert stats["center_source"] == "most massive halo in the group catalogue"
    assert meta["center_kpc"] == pytest.approx(tuple(DWARF))


def test_a_whole_box_reports_a_halo_radius_not_the_box_size(tmp_path):
    """The 90th percentile radius of a box is no virial radius: #64 of the UI log, 3.5 Mpc for a 5.9 Mpc box."""
    rng = np.random.default_rng(2)
    n_halo, n_field, box = 4000, 6000, 6000.0
    halo = np.full(3, 2000.0) + rng.normal(0, 1.0, (n_halo, 3)) * rng.exponential(60.0, (n_halo, 1))
    pos = np.vstack([halo, rng.uniform(0, box, (n_field, 3))]) % box
    path = tmp_path / "box.hdf5"
    with h5py.File(path, "w") as f:
        hd = f.create_group("Header").attrs
        hd["NumPart_ThisFile"] = hd["NumPart_Total"] = [n_halo + n_field, 0, 0, 0, 0, 0]
        hd["NumFilesPerSnapshot"], hd["MassTable"] = 1, [0.0] * 6
        hd["BoxSize"], hd["HubbleParam"], hd["Time"], hd["Redshift"] = box, 1.0, 1.0, 0.0
        hd["Omega0"], hd["OmegaLambda"] = 0.3, 0.7
        g = f.create_group("PartType0")
        g["Coordinates"], g["Velocities"] = pos, np.zeros_like(pos)
        g["Density"] = np.r_[np.full(n_halo, 1e-5), np.full(n_field, 1e-9)] * rng.uniform(0.9, 1.1, len(pos))
        g["Masses"], g["InternalEnergy"] = np.full(len(pos), 5e-3), np.full(len(pos), 1e3)
    meta, *_ = bridge.load_parttype0_multifile(str(path))
    assert meta["box_size_kpc"] == pytest.approx(box) and meta["periodic"]
    assert 50.0 < meta["rvir_kpc"] < 1000.0


def test_a_load_that_cannot_fit_is_refused_before_the_bulk_read(zoom, monkeypatch):
    def no_read(*_a, **_k):
        raise AssertionError("the file was read before the size check")

    monkeypatch.setattr(bridge, "_estimate_dense_center", no_read)
    with pytest.raises(ValueError, match=r"This file has 0\.0 million gas cells.*Choose Auto"):
        bridge.load_parttype0_multifile(str(zoom), max_payload_bytes=100_000)
    monkeypatch.undo()
    # A budget makes it fit; a region is refused as soon as it holds too much.
    bridge.load_parttype0_multifile(str(zoom), max_cells=1000, max_payload_bytes=100_000)
    with pytest.raises(ValueError, match="This region has"):
        bridge.load_parttype0_multifile(str(zoom), radius_kpc=500.0, max_payload_bytes=100_000)


def test_the_worker_reports_progress_only_when_asked(zoom):
    def lines(req):
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "hdf5_mmap_bridge.py"), "--bridge-worker"],
            input=json.dumps(req).encode() + b"\n", capture_output=True, timeout=120,
        )
        out, rows = proc.stdout, []
        while True:
            head, _, out = out.partition(b"\n")
            rows.append(json.loads(head))
            if "ok" in rows[-1]:
                assert struct.unpack("<I", out[:4])[0] > 0
                return rows

    asked = lines({"op": "load", "snapshot": str(zoom), "progress": True})
    assert [r for r in asked if "progress" in r] and asked[-1]["ok"] is True
    assert all(0 <= r["progress"] <= 99 for r in asked[:-1])
    assert len(lines({"op": "load", "snapshot": str(zoom)})) == 1


def test_arepo_compile_options_name_the_code(tmp_path):
    path = tmp_path / "snapshot_150.hdf5"
    for option, label in (("VORONOI", "AREPO/TNG"), ("NTYPES", "Gadget-4")):
        with h5py.File(path, "w") as f:
            f.create_group("Header")
            f.create_group("Parameters")
            f.create_group("Config").attrs[option] = 1
            f["PartType0/Coordinates"], f["PartType0/Density"] = np.zeros((2, 3)), np.ones(2)
        with h5py.File(path) as f:
            assert bridge.detect_sim_code(f, str(path))[0] == label
