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
    # 4D singleton-channel cubes must be rejected so round-trips preserve rank.
    with pytest.raises(ValueError, match="singleton-channel"):
        pack.downsample_volume(np.zeros((64, 64, 64, 1), dtype=np.uint8), target_dim=64)


# ---------------------------------------------------------------------------
# Deterministic CGSPACK1 pack/read/verify tests (Rust wire-format parity)
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def synthetic_256_cubes() -> tuple[np.ndarray, np.ndarray]:
    return (
        pack.generate_synthetic_halo_cube(dim=256, channels=1, seed=11),
        pack.generate_synthetic_halo_cube(dim=256, channels=4, seed=22),
    )


@pytest.mark.parametrize("codec", ["zlib", "none"])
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

    # Verify exact 40-byte canonical Rust CGSPACK1 header layout.
    assert pack.HEADER_SIZE == 40
    magic, version, flags, entry_count, toc_offset, toc_len, toc_crc32, reserved = (
        struct.unpack_from("<8sHHIQQII", b1, 0)
    )
    assert magic == b"CGSPACK1"
    assert version == 1
    assert flags == 0
    assert entry_count == 2
    assert toc_offset >= 40
    assert toc_offset + toc_len == len(b1)
    assert toc_crc32 == (zlib.crc32(b1[toc_offset:]) & 0xFFFFFFFF)
    assert reserved == 0

    # Sorted TOC order in report.
    assert [o.key for o in rep1.objects] == [
        "a-halo-01/L0/density",
        "z-halo-02/L0/rgba",
    ]
    assert rep1.entry_count == 2
    assert rep1.header_bytes == 40
    assert rep1.downsample_ratio == pytest.approx(64.0)
    assert rep1.pack_total_bytes == len(b1)
    assert rep1.objects[0].source_raw_bytes == 256**3
    assert rep1.objects[0].preview_raw_bytes == 64**3
    assert rep1.objects[0].dtype == "u8"
    assert rep1.objects[1].source_raw_bytes == (256**3) * 4
    assert rep1.objects[1].preview_raw_bytes == (64**3) * 4
    assert rep1.objects[1].dtype == "bytes"
    if codec == "zlib":
        assert rep1.codec_compression_ratio > 2.0
        assert rep1.archive_overall_ratio > 128.0
    assert rep2.pack_total_bytes == rep1.pack_total_bytes

    # Lossless round-trip against expected downsampled cubes.
    expected_a = pack.downsample_volume(cube_a, target_dim=64)
    expected_b = pack.downsample_volume(cube_b, target_dim=64)

    with pack.PackReader(p1) as reader:
        assert reader.lookup("nonexistent/L0/density") is None
        assert reader.lookup("nonexistent", 0, "density") is None
        got_a = reader.read_cube("a-halo-01/L0/density")
        got_a_tuple = reader.read_cube("a-halo-01", 0, "density")
        got_b = reader.read_cube("z-halo-02/L0/rgba")
        np.testing.assert_array_equal(got_a, expected_a)
        np.testing.assert_array_equal(got_a_tuple, expected_a)
        np.testing.assert_array_equal(got_b, expected_b)

    # Verify mode passes and achieves microsecond TOC lookup.
    vrep = pack.verify_pack(p1, lookup_iterations=200)
    assert vrep.valid is True
    assert vrep.entry_count == 2
    assert vrep.lookup_iterations == 200
    assert vrep.mean_lookup_us < 1000.0  # sub-millisecond (typically ~1-20 us)


def test_toc_sorting_matches_rust_packkey_tuple_order(tmp_path: Path) -> None:
    """Ensure TOC sorts by (object_id, level_u16, field) exactly like Rust PackKey Ord."""
    cube = np.zeros((16, 16, 16), dtype=np.uint8)
    items = [
        pack.VolumeItem(object_id="halo-1", cube=cube, level=0, field="density"),
        pack.VolumeItem(object_id="halo", cube=cube, level=10, field="density"),
        pack.VolumeItem(object_id="halo", cube=cube, level=2, field="density"),
    ]
    out = tmp_path / "order.cgspack"
    rep = pack.build_pack(items, out, target_dim=16, codec="zlib")
    assert [(o.object_id, o.level, o.field) for o in rep.objects] == [
        ("halo", 2, "density"),
        ("halo", 10, "density"),
        ("halo-1", 0, "density"),
    ]
    assert pack.verify_pack(out).valid is True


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
    raw[8] ^= 0xFF  # corrupt u16 version
    corrupt = tmp_path / "bad_header.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="version"):
        pack.verify_pack(corrupt)

    raw_flags = bytearray(p.read_bytes())
    raw_flags[10] = 1  # non-zero flags
    bad_flags = tmp_path / "bad_flags.cgspack"
    bad_flags.write_bytes(raw_flags)
    with pytest.raises(pack.PackFormatError, match="flags"):
        pack.verify_pack(bad_flags)

    raw_res = bytearray(p.read_bytes())
    raw_res[36] = 1  # non-zero reserved
    bad_res = tmp_path / "bad_reserved.cgspack"
    bad_res.write_bytes(raw_res)
    with pytest.raises(pack.PackFormatError, match="reserved"):
        pack.verify_pack(bad_res)


def test_verify_detects_toc_corruption(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())
    raw[-4] ^= 0x01  # flip bit inside trailing TOC
    corrupt = tmp_path / "bad_toc.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="TOC CRC32"):
        pack.verify_pack(corrupt)


def test_verify_detects_payload_corruption(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    raw = bytearray(p.read_bytes())
    raw[pack.HEADER_SIZE + 8] ^= 0x55  # flip bit inside first payload
    corrupt = tmp_path / "bad_payload.cgspack"
    corrupt.write_bytes(raw)
    with pytest.raises(pack.PackFormatError, match="corrupt zlib|raw CRC32"):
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


def test_verify_detects_trailing_bytes_after_zlib_stream(tmp_path: Path) -> None:
    """Reject valid zlib stream followed by extra unconsumed bytes inside compressed_len."""
    cube = pack.generate_synthetic_halo_cube(dim=16, channels=1, seed=3)
    raw_bytes = cube.tobytes(order="C")
    raw_crc = zlib.crc32(raw_bytes) & 0xFFFFFFFF
    comp_with_junk = zlib.compress(raw_bytes, level=6) + b"JUNK"

    entry = pack.TocEntry(
        object_id="obj-0",
        level=0,
        field="density",
        codec=pack.CODEC_ZLIB,
        dtype=pack.DTYPE_U8,
        dims=(16, 16, 16),
        payload_offset=pack.HEADER_SIZE,
        compressed_len=len(comp_with_junk),
        raw_len=len(raw_bytes),
        raw_crc32=raw_crc,
    )
    toc_bytes = pack.serialize_toc([entry])
    toc_offset = pack.HEADER_SIZE + len(comp_with_junk)
    header = pack.HEADER_STRUCT.pack(
        pack.MAGIC,
        pack.FORMAT_VERSION,
        0,
        1,
        toc_offset,
        len(toc_bytes),
        zlib.crc32(toc_bytes) & 0xFFFFFFFF,
        0,
    )
    out = tmp_path / "trailing_zlib.cgspack"
    out.write_bytes(header + comp_with_junk + toc_bytes)
    with pytest.raises(pack.PackFormatError, match="trailing bytes"):
        pack.verify_pack(out)


def test_verify_detects_overlapping_payload_ranges(tmp_path: Path) -> None:
    p = _build_small_pack(tmp_path)
    with pack.PackReader(p) as reader:
        entries = list(reader.iter_entries())
        toc_offset = reader.header.toc_offset
    raw = bytearray(p.read_bytes())
    payload_section = bytes(raw[pack.HEADER_SIZE : toc_offset])

    # Point entry 1 at entry 0's payload range and rebuild TOC + header.
    bad_entries = list(entries)
    bad_entries[1] = pack.TocEntry(
        object_id=entries[1].object_id,
        level=entries[1].level,
        field=entries[1].field,
        codec=entries[0].codec,
        dtype=entries[0].dtype,
        dims=entries[0].dims,
        payload_offset=entries[0].payload_offset,
        compressed_len=entries[0].compressed_len,
        raw_len=entries[0].raw_len,
        raw_crc32=entries[0].raw_crc32,
    )
    new_toc = pack.serialize_toc(bad_entries)
    new_header = pack.HEADER_STRUCT.pack(
        pack.MAGIC,
        pack.FORMAT_VERSION,
        0,
        len(bad_entries),
        toc_offset,
        len(new_toc),
        zlib.crc32(new_toc) & 0xFFFFFFFF,
        0,
    )
    overlap = tmp_path / "overlap.cgspack"
    overlap.write_bytes(new_header + payload_section + new_toc)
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
            "zlib",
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
    assert build_report["codec"] == "zlib"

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


def test_parse_canonical_key_supports_sim_snap_and_rejects_malformed(tmp_path: Path) -> None:
    assert pack.parse_canonical_key("TNG50-1/099/L0/density") == ("TNG50-1/099", 0, "density")
    assert pack.parse_canonical_key("suite/sub/halo/L12/SB_OVI") == ("suite/sub/halo", 12, "SB_OVI")

    for bad_key in ("no-level", "obj/Lx/density", "obj/L-1/density", "obj/L+0/density", "obj/L0/a/b"):
        with pytest.raises(ValueError):
            pack.parse_canonical_key(bad_key)

    cube = pack.generate_synthetic_halo_cube(dim=16, channels=1, seed=5)
    out = tmp_path / "sim_snap.cgspack"
    pack.build_pack(
        [pack.VolumeItem(object_id="TNG50-1/099", cube=cube, level=0, field="density")],
        out,
        target_dim=16,
        codec="zlib",
    )
    with pack.PackReader(out) as reader:
        entry = reader.lookup("TNG50-1/099/L0/density")
        assert entry is not None
        assert entry.object_id == "TNG50-1/099"
        assert len(reader.read_bytes("TNG50-1/099/L0/density")) == 16**3
        np.testing.assert_array_equal(reader.read_cube("TNG50-1/099/L0/density"), cube)


@pytest.mark.parametrize(
    "dtype",
    [pack.DTYPE_U8, pack.DTYPE_U16_LE, pack.DTYPE_F32_LE, pack.DTYPE_F64_LE],
)
def test_reader_rejects_zero_dim_typed_volumes_on_open(tmp_path: Path, dtype: int) -> None:
    entry = pack.TocEntry(
        object_id="zero-dim",
        level=0,
        field="density",
        codec=pack.CODEC_NONE,
        dtype=dtype,
        dims=(0, 4, 4),
        payload_offset=pack.HEADER_SIZE,
        compressed_len=0,
        raw_len=0,
        raw_crc32=0,
    )
    toc_bytes = pack.serialize_toc([entry])
    header = pack.HEADER_STRUCT.pack(
        pack.MAGIC,
        pack.FORMAT_VERSION,
        0,
        1,
        pack.HEADER_SIZE,
        len(toc_bytes),
        zlib.crc32(toc_bytes) & 0xFFFFFFFF,
        0,
    )
    out = tmp_path / f"zero_dim_{dtype}.cgspack"
    out.write_bytes(header + toc_bytes)
    with pytest.raises(pack.PackFormatError, match="non-zero dims"):
        pack.PackReader(out)


def test_reader_roundtrips_u16_and_f64_payloads(tmp_path: Path) -> None:
    u16_arr = np.arange(12, dtype="<u2").reshape((3, 2, 2)) * 1000
    f64_arr = (np.arange(12, dtype="<f8").reshape((2, 3, 2)) * 0.25) - 1.25
    u16_raw = u16_arr.tobytes(order="C")
    f64_raw = f64_arr.tobytes(order="C")
    u16_comp = zlib.compress(u16_raw, level=6)

    off0 = pack.HEADER_SIZE
    off1 = off0 + len(u16_comp)
    entries = [
        pack.TocEntry(
            object_id="TNG50-1/099",
            level=0,
            field="f64_val",
            codec=pack.CODEC_NONE,
            dtype=pack.DTYPE_F64_LE,
            dims=(2, 3, 2),
            payload_offset=off1,
            compressed_len=len(f64_raw),
            raw_len=len(f64_raw),
            raw_crc32=zlib.crc32(f64_raw) & 0xFFFFFFFF,
        ),
        pack.TocEntry(
            object_id="TNG50-1/099",
            level=0,
            field="u16_val",
            codec=pack.CODEC_ZLIB,
            dtype=pack.DTYPE_U16_LE,
            dims=(3, 2, 2),
            payload_offset=off0,
            compressed_len=len(u16_comp),
            raw_len=len(u16_raw),
            raw_crc32=zlib.crc32(u16_raw) & 0xFFFFFFFF,
        ),
    ]
    toc_bytes = pack.serialize_toc(entries)
    toc_offset = off1 + len(f64_raw)
    header = pack.HEADER_STRUCT.pack(
        pack.MAGIC,
        pack.FORMAT_VERSION,
        0,
        2,
        toc_offset,
        len(toc_bytes),
        zlib.crc32(toc_bytes) & 0xFFFFFFFF,
        0,
    )
    out = tmp_path / "u16_f64.cgspack"
    out.write_bytes(header + u16_comp + f64_raw + toc_bytes)
    assert pack.verify_pack(out).valid is True
    with pack.PackReader(out) as reader:
        got_u16 = np.frombuffer(reader.read_bytes("TNG50-1/099/L0/u16_val"), dtype="<u2").reshape((3, 2, 2))
        got_f64 = np.frombuffer(reader.read_bytes("TNG50-1/099/L0/f64_val"), dtype="<f8").reshape((2, 3, 2))
        np.testing.assert_array_equal(got_u16, u16_arr)
        np.testing.assert_array_equal(got_f64, f64_arr)


def test_non_power_of_two_downsampling_exact_half_up_u8_and_rgba() -> None:
    # Factor=3 downsampling (12^3 -> 4^3) for both 1-channel and 4-channel RGBA cubes
    src_1ch = np.full((12, 12, 12), 10, dtype=np.uint8)
    # In block (0, 0, 0), 14 of 27 voxels = 11 -> sum = 27*10 + 14 = 284; (284 + 13) // 27 = 11
    src_1ch[:3, :3, :3].flat[:14] = 11
    # In block (0, 0, 1), 13 of 27 voxels = 11 -> sum = 27*10 + 13 = 283; (283 + 13) // 27 = 10
    src_1ch[:3, :3, 3:6].flat[:13] = 11
    out_1ch = pack.downsample_volume(src_1ch, target_dim=4)
    assert out_1ch.shape == (4, 4, 4)
    assert out_1ch.dtype == np.uint8
    assert out_1ch[0, 0, 0] == 11
    assert out_1ch[0, 0, 1] == 10
    assert np.all(out_1ch[1:, :, :] == 10)

    src_rgba = np.zeros((12, 12, 12, 4), dtype=np.uint8)
    src_rgba[..., 0] = 27
    src_rgba[..., 1] = 54
    src_rgba[..., 2] = 81
    src_rgba[..., 3] = 255
    out_rgba = pack.downsample_volume(src_rgba, target_dim=4)
    assert out_rgba.shape == (4, 4, 4, 4)
    assert np.all(out_rgba[..., 0] == 27)
    assert np.all(out_rgba[..., 1] == 54)
    assert np.all(out_rgba[..., 2] == 81)
    assert np.all(out_rgba[..., 3] == 255)


def test_cli_manifest_directory_input_and_npz_loading(tmp_path: Path) -> None:
    in_dir = tmp_path / "inputs"
    in_dir.mkdir()
    cube_a = np.full((8, 8, 8), 42, dtype=np.uint8)
    cube_b = np.full((8, 8, 8), 99, dtype=np.uint8)
    np.savez(in_dir / "bundle.npz", nH=cube_a, T=cube_b)
    np.save(in_dir / "solo.npy", np.full((8, 8, 8), 7, dtype=np.uint8))

    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps([{"object_id": "cgm-custom", "path": "inputs/solo.npy", "level": 2, "field": "Z"}]),
        encoding="utf-8",
    )
    out_pack = tmp_path / "combined.cgspack"
    rc = pack.main(
        [
            "--manifest",
            str(manifest_path),
            "--input",
            str(in_dir),
            "--target-dim",
            "4",
            "--lod-level",
            "1",
            "-o",
            str(out_pack),
        ]
    )
    assert rc == 0
    assert pack.verify_pack(out_pack, lookup_iterations=5).valid is True
    with pack.PackReader(out_pack) as r:
        assert r.lookup("cgm-custom/L2/Z") is not None
        assert r.lookup("bundle/L1/nH") is not None
        assert r.lookup("bundle/L1/T") is not None
        assert r.lookup("solo/L1/density") is not None
        assert int(r.read_cube("bundle/L1/nH")[0, 0, 0]) == 42
        assert int(r.read_cube("bundle/L1/T")[0, 0, 0]) == 99


def test_decompress_payload_rejects_decompression_bomb_and_reader_rejects_nul_and_bytes_zero_dims(
    tmp_path: Path,
) -> None:
    bomb = zlib.compress(b"\x00" * 4096, level=9)
    with pytest.raises(pack.PackFormatError, match="expanded beyond declared raw_len"):
        pack.decompress_payload(bomb, pack.CODEC_ZLIB, expected_raw_len=32)

    def write_crafted(name: str, entry: pack.TocEntry, payload: bytes) -> Path:
        toc_bytes = pack.serialize_toc([entry])
        header = pack.HEADER_STRUCT.pack(
            pack.MAGIC,
            pack.FORMAT_VERSION,
            0,
            1,
            pack.HEADER_SIZE + len(payload),
            len(toc_bytes),
            zlib.crc32(toc_bytes) & 0xFFFFFFFF,
            0,
        )
        p = tmp_path / name
        p.write_bytes(header + payload + toc_bytes)
        return p

    nul_obj = write_crafted(
        "nul_obj.cgspack",
        pack.TocEntry("bad\x00id", 0, "nH", pack.CODEC_NONE, pack.DTYPE_U8, (1, 1, 1), pack.HEADER_SIZE, 1, 1, zlib.crc32(b"\x01")),
        b"\x01",
    )
    with pytest.raises(pack.PackFormatError, match="NUL byte"):
        pack.PackReader(nul_obj)

    nul_fld = write_crafted(
        "nul_fld.cgspack",
        pack.TocEntry("halo-1", 0, "n\x00H", pack.CODEC_NONE, pack.DTYPE_U8, (1, 1, 1), pack.HEADER_SIZE, 1, 1, zlib.crc32(b"\x01")),
        b"\x01",
    )
    with pytest.raises(pack.PackFormatError, match="NUL byte"):
        pack.PackReader(nul_fld)

    zero_bytes = write_crafted(
        "zero_bytes.cgspack",
        pack.TocEntry("halo-1", 0, "rgba", pack.CODEC_NONE, pack.DTYPE_BYTES, (0, 2, 2), pack.HEADER_SIZE, 4, 4, zlib.crc32(b"\x01\x02\x03\x04")),
        b"\x01\x02\x03\x04",
    )
    with pytest.raises(pack.PackFormatError, match="non-zero dims"):
        pack.PackReader(zero_bytes)
