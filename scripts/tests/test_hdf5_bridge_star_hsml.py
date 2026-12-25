"""Deferred stellar 16-NN smoothing lengths in scripts/hdf5_mmap_bridge.py must match the eager path bit for bit."""

from __future__ import annotations

import json
import struct
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")
pytest.importorskip("scipy.spatial")

HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent / "hdf5_mmap_bridge.py"
sys.path.insert(0, str(HERE))
import hdf5_fixture as fx  # noqa: E402

N_STARS = 600  # >= 17, so the scipy cKDTree branch runs


def _write_with_stars(path: Path, explicit_hsml: bool = False) -> None:
    fx.write_fixture(str(path), "tng", n_stars=N_STARS)
    if explicit_hsml:
        with h5py.File(path, "a") as f:
            f["PartType4"].create_dataset("StellarHsml", data=np.full(N_STARS, 2.0, dtype=np.float32))


def _run(*args: str) -> subprocess.CompletedProcess:
    proc = subprocess.run([sys.executable, str(BRIDGE), *args], capture_output=True, timeout=180)
    assert proc.returncode == 0, proc.stderr.decode()
    return proc


def _stats(proc: subprocess.CompletedProcess) -> dict:
    line = next(l for l in proc.stderr.decode().splitlines() if l.startswith("CGS_STREAM_STATS:"))
    return json.loads(line.split(":", 1)[1])


def test_deferred_star_hsml_is_bit_identical_to_eager(tmp_path: Path) -> None:
    snap = tmp_path / "cutout.hdf5"
    _write_with_stars(snap)
    npy = tmp_path / "coords.npy"

    eager = _run("--emit-stats", "--", str(snap))
    deferred = _run("--emit-stats", "--defer-star-hsml", str(npy), "--", str(snap))
    assert _stats(deferred)["star_hsml_deferred"] is True
    assert _stats(eager)["star_hsml_deferred"] is False
    assert npy.exists()

    hsml = _run("--star-hsml-from", str(npy)).stdout
    assert len(hsml) == 4 * N_STARS

    # The open stream differs from the eager one only in the star hsml block, which holds the
    # 0.35 kpc placeholder; splicing in the deferred values must give the eager bytes exactly.
    a, b = eager.stdout, deferred.stdout
    assert len(a) == len(b) and a != b
    placeholder = np.full(N_STARS, 0.35, dtype="<f4").tobytes()
    off = b.find(placeholder)
    assert off > 0
    assert b[:off] + hsml + b[off + len(hsml):] == a


def test_explicit_star_hsml_is_never_deferred(tmp_path: Path) -> None:
    snap = tmp_path / "cutout_hsml.hdf5"
    _write_with_stars(snap, explicit_hsml=True)
    npy = tmp_path / "coords.npy"
    eager = _run("--emit-stats", "--", str(snap))
    deferred = _run("--emit-stats", "--defer-star-hsml", str(npy), "--", str(snap))
    assert _stats(deferred)["star_hsml_deferred"] is False
    assert not npy.exists()
    assert deferred.stdout == eager.stdout


def test_star_hsml_from_missing_file_fails_cleanly(tmp_path: Path) -> None:
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--star-hsml-from", str(tmp_path / "nope.npy")],
        capture_output=True,
        timeout=60,
    )
    assert proc.returncode == 1
    assert proc.stdout == b""
    assert b"deferred star hsml failed" in proc.stderr


@pytest.mark.parametrize("with_ages", [True, False])
def test_stars_without_formation_times_are_flagged(tmp_path: Path, with_ages: bool) -> None:
    snap = tmp_path / "cutout.hdf5"
    _write_with_stars(snap)
    if not with_ages:
        with h5py.File(snap, "a") as f:
            del f["PartType4/GFM_StellarFormationTime"]
    proc = _run("--emit-stats", "--", str(snap))
    flags = struct.unpack_from("<I", proc.stdout, 4 + 4 + 8 + 48 + 4)[0]
    assert bool(flags & 1 << 15) is not with_ages
    assert flags & 1 << 4, "masses and velocities are still there"
    assert any("age 5 Gyr assumed" in w for w in _stats(proc)["unit_warnings"]) is not with_ages
