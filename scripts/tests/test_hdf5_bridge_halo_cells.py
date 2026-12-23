"""FoF and subhalo cell ranges from a group catalogue beside a group-ordered (TNG-style) snapshot.

Each cell's mass tags what it is, so the loaded arrays say whether a range holds the right cells.
"""

import pathlib
import sys

import h5py
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import hdf5_mmap_bridge as b  # noqa: E402

BOX, H, Z = 10000.0, 0.7, 0.0
# file order: halo 0 = central (60), satellite (20), unbound (10); halo 1 = central (30), unbound (5); field (75)
RUNS = [("c0", 60, (3000, 3000, 3000), 40), ("s0", 20, (3150, 3000, 3000), 8), ("u0", 10, (3000, 3000, 3000), 150),
        ("c1", 30, (7000, 7000, 7000), 40), ("u1", 5, (7000, 7000, 7000), 150), ("f", 75, (3000, 3000, 3000), 200)]  # fmt: skip
TAG = {name: i + 1.0 for i, (name, *_) in enumerate(RUNS)}
TO_KPC = 1.0 / H


def make(tmp_path, split=(70, 130), catalogue=True, z_cat=Z, drop_group=False, cutout=False, shuffle=False, clump=RUNS[1][2]):
    rng = np.random.default_rng(3)
    pos = np.concatenate([np.array(c) + rng.uniform(-w, w, (n, 3)) for _, n, c, w in RUNS])
    mass = np.concatenate([np.full(n, TAG[name]) for name, n, *_ in RUNS])
    snapdir = tmp_path / "snapdir_099"
    snapdir.mkdir()
    n = len(mass)
    edges = [0, *split, n]
    for k in range(3):
        s = slice(edges[k], edges[k + 1])
        with h5py.File(snapdir / f"snap_099.{k}.hdf5", "w") as f:
            hd = f.create_group("Header").attrs
            hd["NumPart_ThisFile"] = [edges[k + 1] - edges[k], 0, 0, 0, 0, 0]
            hd["NumPart_Total"], hd["NumFilesPerSnapshot"] = [n, 0, 0, 0, 0, 0], 3
            hd["MassTable"], hd["BoxSize"], hd["HubbleParam"] = [0.0] * 6, BOX, H
            hd["Redshift"], hd["Time"], hd["Omega0"], hd["OmegaLambda"] = Z, 1.0, 0.3, 0.7
            if cutout:
                hd["CutoutID"] = 1
            g = f.create_group("PartType0")
            g["Coordinates"], g["Masses"] = pos[s], mass[s]
            g["Velocities"] = np.zeros((s.stop - s.start, 3))
            g["Density"], g["InternalEnergy"] = np.full(s.stop - s.start, 1e-6), np.full(s.stop - s.start, 1e4)
            g["ElectronAbundance"] = np.full(s.stop - s.start, 1.0)
    if catalogue:
        gdir = tmp_path / "groups_099"
        gdir.mkdir()
        gas = lambda *v: np.array([[x, 0, 0, 0, 0, 0] for x in v], dtype="i4")  # noqa: E731
        files = [([90], [60, 20], [0, 0], [RUNS[0][2], clump], [30.0, 6.0]), ([35], [30], [1], [RUNS[3][2]], [30.0])]
        for k, (glen, slen, grnr, spos, half) in enumerate(files[: 1 if drop_group else 2]):
            with h5py.File(gdir / f"fof_subhalo_tab_099.{k}.hdf5", "w") as f:
                hd = f.create_group("Header").attrs
                hd["Ngroups_Total"], hd["Nsubgroups_Total"], hd["Redshift"] = 2, 3, z_cat
                f["Group/GroupLenType"], f["Subhalo/SubhaloLenType"] = gas(*glen), gas(*slen)
                f["Subhalo/SubhaloGrNr"] = np.array([1] * len(grnr) if shuffle else grnr, dtype="i4")
                f["Subhalo/SubhaloPos"], f["Subhalo/SubhaloHalfmassRad"] = np.array(spos, "f4"), np.array(half, "f4")
    return snapdir


def load(path, center, radius=300.0, **kw):
    _, arrays, _, stats = b.load_parttype0_multifile(
        str(path), center_kpc=tuple(c * TO_KPC for c in center), radius_kpc=radius and radius * TO_KPC, **kw
    )
    # back to the tag: Msun = tag x 1e10 / h, times the stride when a cell budget thinned the load
    weight = stats["stride_factor"] if stats["extensive_rescaled"] else 1.0
    return np.round(arrays["mass_msun"] / (weight * 1e10 / H)).astype(int), stats


def tags(mass, cells):
    a, z = cells["range"]
    names = {v: k for k, v in TAG.items()}
    return {names[int(t)]: int(n) for t, n in zip(*np.unique(mass[a:z], return_counts=True))}


def test_ranges_hold_exactly_the_halo_and_the_subhalo(tmp_path):
    mass, stats = load(make(tmp_path), RUNS[0][2])
    h = stats["halo_cells"]
    assert (h["group_id"], h["subhalo_id"], h["n_cells"]) == (0, 0, len(mass))
    assert tags(mass, h["fof"]) == {"c0": 60, "s0": 20, "u0": 10}
    assert tags(mass, h["subhalo"]) == {"c0": 60}
    assert h["fof"]["complete"] and h["subhalo"]["complete"]
    assert len(mass) == 165, "the field cells are loaded too, so the sets are a real selection"


def test_a_satellite_asked_for_by_position_gets_its_own_cells_and_its_hosts_halo(tmp_path):
    mass, stats = load(make(tmp_path), RUNS[1][2])
    h = stats["halo_cells"]
    assert (h["group_id"], h["subhalo_id"]) == (0, 1)
    assert tags(mass, h["subhalo"]) == {"s0": 20}
    assert set(tags(mass, h["fof"])) == {"c0", "s0", "u0"}


def test_a_small_clump_nearer_to_a_rough_centre_does_not_win(tmp_path):
    # 7 from the central (half-mass radius 30), 5 from the clump (half-mass radius 6)
    _, stats = load(make(tmp_path, clump=(3012, 3000, 3000)), (3007, 3000, 3000))
    assert stats["halo_cells"]["subhalo_id"] == 0


def test_the_second_halo_counts_rows_across_shards(tmp_path):
    mass, stats = load(make(tmp_path), RUNS[3][2])
    h = stats["halo_cells"]
    assert (h["group_id"], h["subhalo_id"]) == (1, 2)
    assert tags(mass, h["fof"]) == {"c1": 30, "u1": 5} and tags(mass, h["subhalo"]) == {"c1": 30}


def test_rows_of_unread_shards_still_count(tmp_path):
    mass, stats = load(make(tmp_path), RUNS[3][2], selected_shards={1})
    assert tags(mass, stats["halo_cells"]["fof"]) == {"c1": 30, "u1": 5}


def test_a_crop_or_a_cell_budget_says_the_halo_is_partly_loaded(tmp_path):
    snap = make(tmp_path)
    mass, stats = load(snap, RUNS[0][2], radius=25.0)
    sub = stats["halo_cells"]["subhalo"]
    assert not sub["complete"] and 0 < sub["range"][1] - sub["range"][0] < 60
    assert set(tags(mass, sub)) == {"c0"}
    for budget in (100, 50, 20):
        mass, stats = load(snap, RUNS[0][2], max_cells=budget)
        assert len(mass) <= budget
        assert set(tags(mass, stats["halo_cells"]["subhalo"])) == {"c0"}, budget
        assert set(tags(mass, stats["halo_cells"]["fof"])) == {"c0", "s0", "u0"}, budget
        assert not stats["halo_cells"]["fof"]["complete"]
    # no crop, only a budget: the file itself is read with a stride
    mass, stats = load(snap, RUNS[0][2], radius=None, max_cells=50)
    assert stats["sampling"] == "stride" and len(mass) == 50
    assert tags(mass, stats["halo_cells"]["fof"]) == {"c0": 15, "s0": 5, "u0": 3}


@pytest.mark.parametrize(
    ("kw", "warning"),
    [
        ({"catalogue": False}, None),
        ({"cutout": True}, None),  # a cutout's rows are not the snapshot's rows
        ({"drop_group": True}, "incomplete (1 of 2 haloes"),
        ({"z_cat": 0.5}, "redshift 0.5000"),
        ({"shuffle": True}, "does not describe this snapshot's cell order"),
    ],
)
def test_no_sets_rather_than_wrong_sets(tmp_path, kw, warning):
    _, stats = load(make(tmp_path, **kw), RUNS[0][2])
    assert stats["halo_cells"] is None
    said = [w for w in stats["unit_warnings"] if "roup catalogue" in w]
    assert (said == []) if warning is None else (len(said) == 1 and warning in said[0]), said


def test_a_centre_outside_every_subhalo_and_a_whole_box_have_no_sets(tmp_path):
    snap = make(tmp_path)
    _, stats = load(snap, (3000, 3150, 3000), radius=200.0)
    assert stats["halo_cells"] is None and any("No subhalo" in w for w in stats["unit_warnings"])
    _, _, _, stats = b.load_parttype0_multifile(str(snap))
    assert stats["halo_cells"] is None
