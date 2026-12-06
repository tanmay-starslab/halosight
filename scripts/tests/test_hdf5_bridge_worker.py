"""Tests for the persistent --bridge-worker mode in scripts/hdf5_mmap_bridge.py."""

from __future__ import annotations

import json
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")
pytest.importorskip("scipy.spatial")

HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent / "hdf5_mmap_bridge.py"
sys.path.insert(0, str(HERE))
import hdf5_fixture as fx  # noqa: E402

N_STARS = 400


def _read_exact(stream: Any, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            raise EOFError(f"unexpected EOF after {len(buf)}/{n} bytes")
        buf.extend(chunk)
    return bytes(buf)


def _worker_rpc(proc: subprocess.Popen, req: dict[str, Any]) -> tuple[dict[str, Any], bytes, dict[str, Any] | None]:
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write((json.dumps(req) + "\n").encode("utf-8"))
    proc.stdin.flush()

    header_line = proc.stdout.readline()
    assert header_line, "worker closed stdout before header"
    header = json.loads(header_line.decode("utf-8"))
    if not header.get("ok"):
        return header, b"", None

    payload = bytearray()
    while True:
        (chunk_len,) = struct.unpack("<I", _read_exact(proc.stdout, 4))
        if chunk_len == 0:
            break
        payload.extend(_read_exact(proc.stdout, chunk_len))

    trailer_line = proc.stdout.readline()
    assert trailer_line, "worker closed stdout before trailer"
    trailer = json.loads(trailer_line.decode("utf-8"))
    assert trailer.get("ok") is True
    return header, bytes(payload), trailer


def _run_oneshot(*args: str) -> subprocess.CompletedProcess:
    proc = subprocess.run([sys.executable, str(BRIDGE), *args], capture_output=True, timeout=180)
    assert proc.returncode == 0, proc.stderr.decode()
    return proc


def test_worker_cgs1_and_star_hsml_byte_identical_to_oneshot(tmp_path: Path) -> None:
    snap = tmp_path / "cutout.hdf5"
    fx.write_fixture(str(snap), "tng", n_stars=N_STARS)
    npy_oneshot = tmp_path / "oneshot_coords.npy"
    npy_worker = tmp_path / "worker_coords.npy"

    eager_oneshot = _run_oneshot("--emit-stats", "--", str(snap))
    deferred_oneshot = _run_oneshot("--emit-stats", "--defer-star-hsml", str(npy_oneshot), "--", str(snap))
    hsml_oneshot = _run_oneshot("--star-hsml-from", str(npy_oneshot))

    proc = subprocess.Popen(
        [sys.executable, str(BRIDGE), "--bridge-worker"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        hdr_e, body_e, trl_e = _worker_rpc(proc, {"op": "load", "snapshot": str(snap), "emit_stats": True})
        assert hdr_e["ok"] is True
        assert body_e == eager_oneshot.stdout
        assert trl_e is not None and trl_e["recycle"] is False

        hdr_d, body_d, trl_d = _worker_rpc(
            proc,
            {
                "op": "load",
                "snapshot": str(snap),
                "emit_stats": True,
                "defer_star_hsml": str(npy_worker),
            },
        )
        assert hdr_d["ok"] is True
        assert hdr_d["stats"]["star_hsml_deferred"] is True
        assert body_d == deferred_oneshot.stdout
        assert trl_d is not None and trl_d["recycle"] is False
        assert npy_worker.is_file()

        hdr_h, body_h, trl_h = _worker_rpc(proc, {"op": "star_hsml", "path": str(npy_worker)})
        assert hdr_h["ok"] is True
        assert body_h == hsml_oneshot.stdout
        assert len(body_h) == 4 * N_STARS
        assert trl_h is not None

        _worker_rpc(proc, {"op": "shutdown"})
    finally:
        proc.wait(timeout=15)
    assert proc.returncode == 0


def test_worker_survives_application_errors_and_serves_next_request(tmp_path: Path) -> None:
    snap = tmp_path / "cutout.hdf5"
    fx.write_fixture(str(snap), "tng", n_stars=64)

    proc = subprocess.Popen(
        [sys.executable, str(BRIDGE), "--bridge-worker"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        hdr_err, body_err, trl_err = _worker_rpc(
            proc, {"op": "load", "snapshot": str(tmp_path / "missing.hdf5")}
        )
        assert hdr_err["ok"] is False
        assert "not found" in hdr_err["error"]
        assert body_err == b""
        assert trl_err is None

        hdr_bad_hsml, _, _ = _worker_rpc(
            proc, {"op": "star_hsml", "path": str(tmp_path / "missing.npy")}
        )
        assert hdr_bad_hsml["ok"] is False

        hdr_ok, body_ok, trl_ok = _worker_rpc(proc, {"op": "load", "snapshot": str(snap)})
        assert hdr_ok["ok"] is True
        assert body_ok.startswith(b"CGS1")
        assert trl_ok is not None and trl_ok["ok"] is True

        _worker_rpc(proc, {"op": "shutdown"})
    finally:
        proc.wait(timeout=15)
    assert proc.returncode == 0


def test_worker_recycles_cleanly_above_max_idle_rss_mb(tmp_path: Path) -> None:
    if not Path("/proc/self/statm").exists():
        pytest.skip("/proc/self/statm unavailable on this platform")

    snap = tmp_path / "cutout.hdf5"
    fx.write_fixture(str(snap), "tng", n_stars=64)

    proc = subprocess.Popen(
        [sys.executable, str(BRIDGE), "--bridge-worker", "--max-idle-rss-mb", "0.001"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        hdr, body, trl = _worker_rpc(proc, {"op": "load", "snapshot": str(snap)})
        assert hdr["ok"] is True
        assert body.startswith(b"CGS1")
        assert trl is not None
        assert trl["rss_mb"] is not None and trl["rss_mb"] > 0.0
        assert trl["recycle"] is True
    finally:
        proc.wait(timeout=15)
    assert proc.returncode == 0
