"""Tests for scripts/build_offline_preview_pack.py (Wave-84C CGSPACK1 preview pack builder)."""

from __future__ import annotations

import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_offline_preview_pack as pack  # noqa: E402


# ---------------------------------------------------------------------------
# Downsampling tests
# ---------------------------------------------------------------------------


def test_downsample_256_u8_to_64_uniform_and_checkerboard() -> None:
    uniform = np.full((256, 256, 256), 173, dtype=np.uint8)
    out = pack.downsample_volume(uniform, target_dim=64)
    assert out.shape == (64, 64, 64)
    assert out.dtype == np.uint8
    assert np.all(out == 173)

    # Alternating 0 and 200 along x -> exact average 100 after 2x2x2 stages.
    checker = np.zeros((256, 256, 256), dtype=np.uint8)
    checker[1::2, :, :] = 200
    out_checker = pack.downsample_volume(checker, target_dim=64)
    assert out_checker.shape == (64, 64, 64)
    assert np.all(out_checker == 100)


def test_downsample_256_rgba_to_64_preserves_channels_independently() -> None:
    rgba = np.zeros((256, 256, 256, 4), dtype=np.uint8)
    rgba[..., 0] = 40
    rgba[..., 1] = 120
    rgba[..., 2] = 200
    rgba[..., 3] = 255

    # Paint a single 4x4x4 corner block with distinct channel values.
    rgba[0:4, 0:4, 0:4, 0] = 80
    rgba[0:4, 0:4, 0:4, 1] = 160
    rgba[0:4, 0:4, 0:4, 2] = 240
    rgba[0:4, 0:4, 0:4, 3] = 128

    out = pack.downsample_volume(rgba, target_dim=64)
    assert out.shape == (64, 64, 64, 4)
    assert out.dtype == np.uint8
    assert tuple(out[0, 0, 0]) == (80, 160, 240, 128)
    assert tuple(out[1, 0, 0]) == (40, 120, 200, 255)


def test_downsample_validation_errors() -> None:
    with pytest.raises(ValueError, match="uint8"):
        pack.downsample_volume(np.zeros((64, 64, 64), dtype=np.float32))
    with pytest.raises(ValueError, match="cubic"):
        pack.downsample_volume(np.zeros((64, 64, 32), dtype=np.uint8))
    with pytest.raises(ValueError, match="larger target"):
        pack.downsample_volume(np.zeros((32, 32, 32), dtype=np.uint8), target_dim=64)


# ---------------------------------------------------------------------------
# Deterministic CGSPACK1 pack/read/verify tests
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def synthetic_256_cubes() -> tuple[np.ndarray, np.ndarray]:
    return (
        pack.generate_synthetic_halo_cube(dim=256, channels=1, seed=11),
        pack.generate_synthetic_halo_cube(dim=256, channels=4, seed=22),
    )


@pytest.mark.parametrize("codec", ["zlib", "gzip", "none"])
def test_build_is_deterministic_and_roundtrips_losslessly(
    tmp_path: Path,
    codec: str,
    synthetic_256_cubes: tuple[np.ndarray, np.ndarray],
) -> None:
    cube_a, cube_b = synthetic_256_cubes

    items_order_1 = [
        pack.VolumeItem(object_id="z-halo-02", cube=cube_b, level=0, field="rgba"),
        pack.VolumeItem(object_id="a-halo-01", cube=cube_a, level=0, field="density"),
    ]
    items_order_2 = list(reversed(items_order_1))

    p1 = tmp_path / f"pack1_{codec}.cgspack"
    p2 = tmp_path / f"pack2_{codec}.cgspack"

    rep1 = pack.build_pack(items_order_1, p1, target_dim=64, codec=codec, compression_level=6)
    rep2 = pack.build_pack(items_order_2, p2, target_dim=64, codec=codec, compression_level=6)

    # Byte-for-byte deterministic regardless of input ordering.
    b1 = p1.read_bytes()
    b2 = p2.read_bytes()
    assert hashlib.sha256(b1).hexdigest() == hashlib.sha256(b2).hexdigest()
    assert b1[:8] == b"CGSPACK1"

    # Sorted TOC order in report.
    assert [o.key for o in rep1.objects] == [
        "a-halo-01/L0/density",
        "z-halo-02/L0/rgba",
    ]
    assert rep1.entry_count == 2
    assert rep1.downsample_ratio == pytest.approx(64.0)
    assert rep1.pack_total_bytes == len(b1)
    assert rep1.objects[0].source_raw_bytes == 256**3
    assert rep1.objects[0].preview_raw_bytes == 64**3
    assert rep1.objects[1].source_raw_bytes == (256**3) * 4
    assert rep1.objects[1].preview_raw_bytes == (64**3) * 4
    if codec in ("zlib", "gzip"):
        assert rep1.codec_compression_ratio > 2.0
        assert rep1.archive_overall_ratio > 128.0
    assert rep2.pack_total_bytes == rep1.pack_total_bytes

    # Lossless round-trip against expected downsampled cubes.
    expected_a = pack.downsample_volume(cube_a, target_dim=64)
    expected_b = pack.downsample_volume(cube_b, target_dim=64)

    with pack.PackReader(p1) as reader:
        assert reader.lookup("nonexistent/L0/density") is None
        got_a = reader.read_cube("a-halo-01/L0/density")
        got_b = reader.read_cube("z-halo-02/L0/rgba")
        np.testing.assert_array_equal(got_a, expected_a)
        np.testing.assert_array_equal(got_b, expected_b)

    # Verify mode passes and achieves microsecond TOC lookup.
    vrep = pack.verify_pack(p1, lookup_iterations=200)
    assert vrep.valid is True
    assert vrep.entry_count == 2
    assert vrep.lookup_iterations == 200
    assert vrep.mean_lookup_us < 1000.0  # sub-millisecond (typically ~2-20 us)


def test_duplicate_keys_rejected(tmp_path: Path) -> None:
    cube = np.zeros((64, 64, 64), dtype=np.uint8)
    items = [
        pack.VolumeItem(object_id="halo-1", cube=cube, level=0, field="density"),
        pack.VolumeItem(object_id="halo-1", cube=cube, level=0, field="density"),
    ]
    with pytest.raises(ValueError, match="duplicate canonical key"):
        pack.build_pack(items, tmp_path / "dup.cgspack")


# ---------------------------------------------------------------------------
# Integrity & corruption detection tests
# ---------------------------------------------------------------------------


def _build_small_pack(tmp_path: Path) -> Path:
    items = [
        pack.VolumeItem(
            object_id=f"obj-{i:03d}",
            cube=pack.generate_synthetic_halo_cube(dim=64, channels=1, seed=i),
            level=0,
            field="density",
        )
        for i in range(8)
    ]
    out = tmp_path / "sample.cgspack"
    pack.build_pack(items, out, target_dim=64, codec="zlib")
    return out


def test_verify_detects_header_corruption(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())
    raw[10] ^= 0xFF  # flip bit in version/flags inside header
    corrupt = tmp_path / "bad_header.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="version|header CRC32"):
        pack.verify_pack(corrupt)


def test_verify_detects_toc_corruption(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())
    raw[pack.HEADER_SIZE + 12] ^= 0x01  # flip bit in TOC
    corrupt = tmp_path / "bad_toc.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="TOC CRC32"):
        pack.verify_pack(corrupt)


def test_verify_detects_payload_corruption(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())
    raw[-10] ^= 0x55  # flip bit inside last payload
    corrupt = tmp_path / "bad_payload.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="compressed CRC32"):
        pack.verify_pack(corrupt)


def test_verify_detects_truncation_and_trailing_bytes(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = p.read_bytes()

    trunc = tmp_path / "truncated.cgspack"
    trunc.write_bytes(raw[:-4])
    with pytest.raises(pack.PackFormatError, match="file size mismatch"):
        pack.verify_pack(trunc)

    trailing = tmp_path / "trailing.cgspack"
    trailing.write_bytes(raw + b"\x00\x01")
    with pytest.raises(pack.PackFormatError, match="file size mismatch"):
        pack.verify_pack(trailing)


def test_verify_detects_overlapping_payload_ranges(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())

    # Point entry 1's payload_offset to entry 0's payload_offset and recompute TOC + header CRCs.
    e0 = list(pack.TOC_ENTRY_STRUCT.unpack_from(raw, pack.HEADER_SIZE))
    e1 = list(pack.TOC_ENTRY_STRUCT.unpack_from(raw, pack.HEADER_SIZE + pack.TOC_ENTRY_SIZE))
    e1[2] = e0[2]  # payload_offset
    e1[3] = e0[3]  # compressed_len
    e1[4] = e0[4]  # raw_len
    e1[5] = e0[5]  # raw_crc32
    e1[6] = e0[6]  # compressed_crc32
    pack.TOC_ENTRY_STRUCT.pack_into(raw, pack.HEADER_SIZE + pack.TOC_ENTRY_SIZE, *e1)

    header = list(pack.HEADER_STRUCT.unpack_from(raw, 0))
    toc_off = header[5]
    toc_len = header[6]
    new_toc_crc = zlib.crc32(raw[toc_off : toc_off + toc_len]) & 0xFFFFFFFF
    header[9] = new_toc_crc
    prefix = struct.pack("<8sIIIIQQQQI", *header[:10])
    new_hdr_crc = zlib.crc32(prefix) & 0xFFFFFFFF
    raw[: pack.HEADER_SIZE] = prefix + struct.pack("<I", new_hdr_crc)

    overlap = tmp_path / "overlap.cgspack"
    overlap.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="overlapping payload"):
        pack.verify_pack(overlap)


# ---------------------------------------------------------------------------
# CLI & file loader tests
# ---------------------------------------------------------------------------


def test_cli_build_and_verify_from_npy_raw_and_synthetic(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    npy_path = tmp_path / "galaxy_a.npy"
    np.save(npy_path, pack.generate_synthetic_halo_cube(dim=128, channels=1, seed=7))

    raw_path = tmp_path / "galaxy_b.raw"
    raw_cube = pack.generate_synthetic_halo_cube(dim=64, channels=4, seed=8)
    raw_path.write_bytes(raw_cube.tobytes(order="C"))

    out_pack = tmp_path / "catalog.cgspack"
    build_json_path = tmp_path / "build_report.json"
    verify_json_path = tmp_path / "verify_report.json"

    rc = pack.main(
        [
            "--input",
            str(npy_path),
            "--input",
            str(raw_path),
            "--output",
            str(out_pack),
            "--codec",
            "gzip",
            "--json-report",
            str(build_json_path),
        ]
    )
    assert rc == 0
    stdout = capsys.readouterr().out
    assert "CGSPACK1 archive built:" in stdout
    assert "galaxy_a/L0/density" in stdout
    assert "galaxy_b/L0/density" in stdout

    build_report = json.loads(build_json_path.read_text(encoding="utf-8"))
    assert build_report["format"] == "CGSPACK1"
    assert build_report["entry_count"] == 2
    assert build_report["codec"] == "gzip"

    rc_v = pack.main(
        [
            "--verify",
            str(out_pack),
            "--lookup-iters",
            "100",
            "--json",
            "--json-report",
            str(verify_json_path),
        ]
    )
    assert rc_v == 0
    v_stdout = capsys.readouterr().out
    v_report = json.loads(v_stdout)
    assert v_report["valid"] is True
    assert v_report["entry_count"] == 2
    assert v_report["lookup_benchmark"]["iterations"] == 100
    assert json.loads(verify_json_path.read_text(encoding="utf-8")) == v_report


def test_cli_verify_returns_nonzero_on_corrupt_pack(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad = tmp_path / "not_a_pack.cgspack"
    bad.write_bytes(b"NOTVALID" + b"\x00" * 100)
    rc = pack.main(["--verify", str(bad)])
    assert rc == 2
    err = capsys.readouterr().err
    assert "CGSPACK1 verify FAILED" in err
