"""SIMBA import paths in scripts/hdf5_mmap_bridge.py: detection, --max-cells sampling,
periodic --bbox and the disk-frame fallback."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent / "hdf5_mmap_bridge.py"
CASES = json.loads((HERE / "simba_detection_cases.json").read_text())["cases"]


@pytest.fixture(scope="module")
def br():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write(path: Path, coords, box: float, vels=None, chunks=None, header_extra=None, extra_fields=()):
    """Physical-unit file: z = 0, h = 1, kpc / 1e10 Msun / km/s, non-comoving."""
    n = coords.shape[0]
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        for k, v in {
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 1.0,
            "BoxSize": box,
            "ComovingIntegrationOn": 0,
            "UnitLength_in_cm": 3.085678e21,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
            "NumPart_ThisFile": np.array([n, 0, 0, 0, 0, 0], dtype=np.int64),
            "NumPart_Total": np.array([n, 0, 0, 0, 0, 0], dtype=np.int64),
            "MassTable": np.zeros(6),
            **(header_extra or {}),
        }.items():
            hdr.attrs[k] = v
        g = f.create_group("PartType0")
        kw = {"chunks": chunks, "compression": "gzip"} if chunks else {}
        g.create_dataset("Coordinates", data=coords, **({"chunks": (chunks[0], 3), "compression": "gzip"} if chunks else {}))
        g.create_dataset("Density", data=np.full(n, 1e-6), **kw)
        g.create_dataset("InternalEnergy", data=np.full(n, 100.0), **kw)
        g.create_dataset("Masses", data=np.full(n, 1e-5), **kw)
        if vels is not None:
            g.create_dataset("Velocities", data=vels)
        for name in extra_fields:
            g.create_dataset(name, data=np.zeros(n, dtype=np.float32))


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_simba_detection_matches_shared_table(br, tmp_path: Path, case) -> None:
    path = tmp_path / "snap_100.hdf5"
    fields = [k for k in case["fields"] if k not in ("Coordinates", "Density", "InternalEnergy", "Masses")]
    _write(path, np.zeros((2, 3)), 100.0, extra_fields=fields)
    with h5py.File(path, "r") as f:
        code, _ = br.detect_sim_code(f, str(path))
    assert (code == "SIMBA") is case["simba"], code


def test_simba_filename_never_overrides_tng_fields(br, tmp_path: Path) -> None:
    path = tmp_path / "simba_vs_tng.hdf5"
    _write(path, np.zeros((2, 3)), 100.0, extra_fields=("GFM_Metallicity", "GFM_Metals"))
    with h5py.File(path, "r") as f:
        assert br.detect_sim_code(f, str(path))[0] == "AREPO/TNG"


def test_mufasa_simulation_name_is_detected(br, tmp_path: Path) -> None:
    path = tmp_path / "snap_100.hdf5"
    _write(path, np.zeros((2, 3)), 100.0, header_extra={"SimulationName": "MUFASA m50n512"},
           extra_fields=("SmoothingLength", "Metallicity"))
    with h5py.File(path, "r") as f:
        assert br.detect_sim_code(f, str(path))[0] == "SIMBA"


def _line(n: int):
    """Rows sorted by position, as in space-ordered snapshots: x = 0.01 * i kpc."""
    c = np.zeros((n, 3))
    c[:, 0] = 0.01 * np.arange(n)
    c[:, 1:] = 5.0
    return c


def test_max_cells_takes_a_true_stride_on_contiguous_datasets(br, tmp_path: Path) -> None:
    n, budget = 200_000, 2_000  # step 100 > 16: the old planner returned 7 contiguous blocks
    path = tmp_path / "sorted.hdf5"
    _write(path, _line(n), 1.0e6)
    _meta, arrays, _s, stats = br.load_parttype0_multifile(str(path), max_cells=budget)
    x = np.sort(arrays["x_kpc"].astype(np.float64))
    assert x.size == budget
    np.testing.assert_allclose(np.diff(x), 0.01 * (n // budget), rtol=1e-3)
    assert x[-1] - x[0] == pytest.approx(0.01 * (n - n // budget), rel=1e-3)
    assert stats["sampling"] == "stride" and stats["strided_by_budget"]


def test_max_cells_near_budget_is_still_uniform(br, tmp_path: Path) -> None:
    n, budget = 30_000, 20_000  # ceil step 2 at read time (floor would read all 30k, then cut)
    path = tmp_path / "sorted.hdf5"
    _write(path, _line(n), 1.0e6)
    _meta, arrays, _s, stats = br.load_parttype0_multifile(str(path), max_cells=budget)
    x = np.sort(arrays["x_kpc"].astype(np.float64))
    assert x.size == n // 2
    np.testing.assert_allclose(np.diff(x), 0.02, rtol=1e-3)
    assert stats["sampling"] == "stride"


def test_max_cells_stride_runs_across_shards(br, tmp_path: Path) -> None:
    line = _line(2_000)
    for k, (a, b) in enumerate(((0, 1_001), (1_001, 2_000))):  # uneven shards
        _write(tmp_path / f"snap_000.{k}.hdf5", line[a:b], 1.0e6)
    _meta, arrays, _s, stats = br.load_parttype0_multifile(str(tmp_path / "snap_000.0.hdf5"), max_cells=100)
    x = np.sort(arrays["x_kpc"].astype(np.float64))
    assert x.size == 100  # ceil(2000 / 100) = 20: one global stride, no post-loop halving
    np.testing.assert_allclose(np.diff(x), 0.2, rtol=1e-3)
    assert stats["shards_read"] == 2


def test_max_cells_on_gzip_chunks_is_labelled_block_sampling(br, tmp_path: Path) -> None:
    path = tmp_path / "sorted_gzip.hdf5"
    _write(path, _line(200_000), 1.0e6, chunks=(4096,))
    _meta, arrays, _s, stats = br.load_parttype0_multifile(str(path), max_cells=2_000)
    assert 0 < arrays["x_kpc"].size <= 2_000
    assert stats["sampling"] == "blocks"


def test_bbox_wraps_across_the_periodic_edge(br, tmp_path: Path) -> None:
    box = 100.0
    near = np.array([[x, y, z] for x in (1.0, 99.0) for y in (1.0, 99.0) for z in (1.0, 99.0)])
    far = np.full((8, 3), 50.0) + np.arange(8)[:, None] * 0.1
    coords = np.vstack([near, far])
    vels = np.tile([10.0, -20.0, 5.0], (16, 1))  # 16 cells: too few for a disk axis
    path = tmp_path / "edge.hdf5"
    _write(path, coords, box, vels=vels)
    meta, arrays, _s, _stats = br.load_parttype0_multifile(str(path), bbox=(-5.0, -5.0, -5.0, 5.0, 5.0, 5.0))
    assert meta["num_cells"] == 8
    pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1)
    # Recentred on the bbox centre, the wrapped cells sit at -1 and the others at +1.
    np.testing.assert_allclose(np.abs(pos), 1.0, rtol=1e-5)
    assert sorted(set(np.round(pos[:, 0], 3))) == [-1.0, 1.0]
    # Too few cells for an angular-momentum axis: the frame stays the simulation axes.
    assert meta["xhat"] == (1.0, 0.0, 0.0) and meta["yhat"] == (0.0, 1.0, 0.0)


def _write_stars(path: Path, coords) -> None:
    n = coords.shape[0]
    with h5py.File(path, "w") as f:
        g = f.create_group("PartType4")
        g.create_dataset("Coordinates", data=coords)
        g.create_dataset("StellarFormationTime", data=np.full(n, 0.5))
        g.create_dataset("Masses", data=np.full(n, 1e-5))


def _stars(br, shards, **kw):
    return br._load_stars_multifile(
        [str(p) for p in shards], 1.0, 1.0, 1.0, 1.0, 1.0,
        np.zeros(3), np.zeros(3), np.eye(3), **kw,
    )


def test_star_stride_runs_across_uneven_shards(br, tmp_path: Path) -> None:
    line = _line(2_000)
    shards = [tmp_path / f"stars.{k}.hdf5" for k in (0, 1)]
    for p, (a, b) in zip(shards, ((0, 1_001), (1_001, 2_000))):
        _write_stars(p, line[a:b])
    out = _stars(br, shards, max_stars=100)
    x = np.sort(out["x_kpc"].astype(np.float64))
    assert x.size == 100
    np.testing.assert_allclose(np.diff(x), 0.2, rtol=1e-3)


def test_star_bbox_wraps_across_the_periodic_edge(br, tmp_path: Path) -> None:
    coords = np.array([[1.0, 50.0, 50.0], [99.0, 50.0, 50.0], [50.0, 50.0, 50.0]])
    path = tmp_path / "stars.hdf5"
    _write_stars(path, coords)
    out = _stars(br, [path], bbox=(-5.0, 45.0, 45.0, 5.0, 55.0, 55.0), periodic_box=100.0)
    assert out["x_kpc"].size == 2


def _rotating_box(path: Path, comoving: bool) -> None:
    """A box filled with gas plus a dense ring in the y-z plane spinning about +x at the centre."""
    rng = np.random.default_rng(7)
    box = 1000.0
    fill = rng.uniform(0.0, box, size=(2_000, 3))
    phi = np.linspace(0.0, 2.0 * np.pi, 200, endpoint=False)
    ring = np.full((200, 3), box / 2)
    ring[:, 1] += 5.0 * np.cos(phi)
    ring[:, 2] += 5.0 * np.sin(phi)
    vels = np.zeros((2_200, 3))
    vels[2_000:, 1] = -100.0 * np.sin(phi)
    vels[2_000:, 2] = 100.0 * np.cos(phi)
    extra = {"ComovingIntegrationOn": int(comoving), "Omega0": 0.3 if comoving else 0.0}
    _write(path, np.vstack([fill, ring]), box, vels=vels, header_extra=extra)
    with h5py.File(path, "r+") as f:
        rho = f["PartType0/Density"][...]
        rho[2_000:] = 1e-2  # densest cells: the load centres on the ring
        f["PartType0/Density"][...] = rho


def test_uncropped_cosmological_box_keeps_the_simulation_axes(br, tmp_path: Path) -> None:
    path = tmp_path / "box.hdf5"
    _rotating_box(path, comoving=True)
    meta, *_ = br.load_parttype0_multifile(str(path))
    assert meta["xhat"] == (1.0, 0.0, 0.0) and meta["yhat"] == (0.0, 1.0, 0.0)
    assert meta["lhat"] == (0.0, 0.0, 1.0)


def test_isolated_run_still_rotates_into_the_disk_frame(br, tmp_path: Path) -> None:
    path = tmp_path / "iso.hdf5"
    _rotating_box(path, comoving=False)
    meta, *_ = br.load_parttype0_multifile(str(path))
    assert meta["lhat"] == (0.0, 0.0, 1.0)
    np.testing.assert_allclose(meta["file_to_local_basis"][2], (1.0, 0.0, 0.0), atol=1e-6)


def test_cropped_cosmological_load_still_rotates_into_the_disk_frame(br, tmp_path: Path) -> None:
    path = tmp_path / "box.hdf5"
    _rotating_box(path, comoving=True)
    meta, *_ = br.load_parttype0_multifile(str(path), center_kpc=(500.0, 500.0, 500.0), radius_kpc=50.0)
    assert meta["lhat"] == (0.0, 0.0, 1.0)
    np.testing.assert_allclose(meta["file_to_local_basis"][2], (1.0, 0.0, 0.0), atol=1e-6)


def test_simba_gizmo_default_units_are_notes_not_warnings(br, tmp_path: Path) -> None:
    import hdf5_fixture

    # GIZMO User Guide, "Snapshot & Initial Condition Files > Units": 1 h^-1 kpc, 1e10 h^-1 Msun, 1 km/s.
    assert (br.UNIT_LENGTH_CM, br.UNIT_MASS_G, br.UNIT_VEL_CMS) == (
        3.0856775814913673e21,
        1.0e10 * 1.988409870698051e33,
        1.0e5,
    )
    simba, fire = tmp_path / "simba.hdf5", tmp_path / "fire.hdf5"
    hdf5_fixture.write_fixture(str(simba), "simba")
    hdf5_fixture.write_fixture(str(fire), "fire")
    *_, stats = br.load_parttype0_multifile(str(simba))
    # The fixture has no Velocities on purpose (identity disk frame); that is the only warning left.
    assert stats["unit_warnings"] == ["Gas Velocities not found; velocities set to 0 km/s"]
    notes ="\n".join(stats["unit_notes"])
    for key in ("UnitLength_in_cm", "UnitMass_in_g", "UnitVelocity_in_cm_per_s", "ComovingIntegrationOn"):
        assert key in notes
    # Other codes keep the same fallbacks as warnings.
    *_, stats = br.load_parttype0_multifile(str(fire))
    assert any("ComovingIntegrationOn" in w for w in stats["unit_warnings"])
    assert stats["unit_notes"] == []
