"""Real SIMBA snapshot through the bridge. Skipped unless HALOSIGHT_TEST_SIMBA_SNAP points at a
snapshot such as snap_m50n512_143.hdf5 (about 1-3 min on Lustre)."""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

SNAP = os.environ.get("HALOSIGHT_TEST_SIMBA_SNAP", "")
pytestmark = pytest.mark.skipif(not Path(SNAP).is_file(), reason="set HALOSIGHT_TEST_SIMBA_SNAP")
BRIDGE = Path(__file__).resolve().parent.parent / "hdf5_mmap_bridge.py"


@pytest.fixture(scope="module")
def br():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _pos(arrays):
    return np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1).astype(np.float64)


def test_real_simba_full_box_stride(br) -> None:
    with h5py.File(SNAP, "r") as f:
        assert br.detect_sim_code(f, SNAP)[0] == "SIMBA"
        _z, _a, _h, box, _om, _ol = br._extract_cosmology_and_box(f, "SIMBA")
    meta, arrays, _s, stats = br.load_parttype0_multifile(SNAP, max_cells=200_000)
    assert stats["sampling"] == "stride" and 0.9 * 200_000 <= meta["num_cells"] <= 200_000
    # A true stride covers the whole box: every cell of an 8^3 grid is occupied.
    cell = np.floor((_pos(arrays) / box + 0.5) * 8).astype(int) % 8
    assert len({tuple(c) for c in cell}) == 512
    assert meta["xhat"] == (1.0, 0.0, 0.0) and meta["lhat"] == (0.0, 0.0, 1.0)
    assert stats["unit_warnings"] == [] and len(stats["unit_notes"]) == 4


def test_real_simba_bbox_is_periodic(br) -> None:
    with h5py.File(SNAP, "r") as f:
        box = br._extract_cosmology_and_box(f, "SIMBA")[3]
    lo = (-1000.0, 20000.0, 20000.0, 1000.0, 24000.0, 24000.0)
    hi = (box - 1000.0, 20000.0, 20000.0, box + 1000.0, 24000.0, 24000.0)
    m_lo, a_lo, *_ = br.load_parttype0_multifile(SNAP, bbox=lo)
    m_hi, a_hi, *_ = br.load_parttype0_multifile(SNAP, bbox=hi)
    x = _pos(a_lo)[:, 0]
    assert (x < 0).any() and (x > 0).any() and np.abs(x).max() <= 1000.0 * (1 + 1e-5)
    assert m_lo["num_cells"] == m_hi["num_cells"] > 0
