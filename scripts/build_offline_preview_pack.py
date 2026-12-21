#!/usr/bin/env python3
"""Build and verify deterministic CGSPACK1 offline 64^3 preview volume packs.

Pure-stdlib + NumPy CLI and library for:
- Downsampling 256^3 u8/RGBA volume cubes into ultra-compact 64^3 offline
  preview cubes via deterministic integer 2x2x2 block-averaging stages
  (256^3 -> 128^3 -> 64^3).
- Packing preview cubes into the canonical ``CGSPACK1`` binary archive format
  (100% wire-compatible with Rust ``cgs_core::packfile::PackfileReader``):
  * 40-byte little-endian header: ``magic[8]``, ``version(u16)``, ``flags(u16)``,
    ``entry_count(u32)``, ``toc_offset(u64)``, ``toc_len(u64)``,
    ``toc_crc32(u32)``, ``reserved(u32=0)``
  * Contiguous payload section starting at byte 40 (uncompressed or RFC 1950
    ``zlib`` compressed)
  * Trailing strictly sorted Table of Contents (TOC) keyed by
    ``(object_id, level, field)`` supporting ``O(log N)`` microsecond
    binary-search lookup
  * End-to-end IEEE 802.3 CRC32 integrity checks on both the TOC and every
    decoded payload, plus bounded decompression and trailing-byte rejection
- Reporting exact compression ratios and per-object byte sizes.
- Validating pack integrity and benchmarking TOC lookup latency via ``--verify``.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import mmap
import os
import stat
import struct
import sys
import tempfile
import time
import zlib
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np

# ---------------------------------------------------------------------------
# CGSPACK1 binary format constants (matches crates/cgs-core/src/packfile.rs)
# ---------------------------------------------------------------------------

MAGIC = b"CGSPACK1"
FORMAT_VERSION = 1

CODEC_NONE = 0
CODEC_ZLIB = 1

CODEC_NAME_TO_ID = {
    "none": CODEC_NONE,
    "zlib": CODEC_ZLIB,
}
CODEC_ID_TO_NAME = {v: k for k, v in CODEC_NAME_TO_ID.items()}

DTYPE_BYTES = 0
DTYPE_U8 = 1
DTYPE_F32_LE = 2
DTYPE_F64_LE = 3
DTYPE_U16_LE = 4

DTYPE_ID_TO_NAME = {
    DTYPE_BYTES: "bytes",
    DTYPE_U8: "u8",
    DTYPE_F32_LE: "f32le",
    DTYPE_F64_LE: "f64le",
    DTYPE_U16_LE: "u16le",
}
DTYPE_ELEM_SIZE = {
    DTYPE_BYTES: 1,
    DTYPE_U8: 1,
    DTYPE_U16_LE: 2,
    DTYPE_F32_LE: 4,
    DTYPE_F64_LE: 8,
}

# Header layout (40 bytes, little-endian):
#   magic[8], version(u16), flags(u16), entry_count(u32),
#   toc_offset(u64), toc_len(u64), toc_crc32(u32), reserved(u32)
HEADER_STRUCT = struct.Struct("<8sHHIQQII")
HEADER_SIZE = HEADER_STRUCT.size  # 40 bytes

# Fixed tail of each variable-length TOC entry (42 bytes, little-endian):
#   codec(u8), dtype(u8), dim_x(u32), dim_y(u32), dim_z(u32),
#   offset(u64), compressed_len(u64), raw_len(u64), crc32(u32)
TOC_TAIL_STRUCT = struct.Struct("<BBIIIQQQI")
TOC_TAIL_SIZE = TOC_TAIL_STRUCT.size  # 42 bytes
_U16_STRUCT = struct.Struct("<H")

MAX_ENTRIES = 262_144
MAX_TOC_BYTES = 64 * 1024 * 1024
MAX_KEY_PART_BYTES = 256
MAX_ENTRY_RAW_BYTES = 512 * 1024 * 1024
MAX_ENTRY_COMPRESSED_BYTES = 512 * 1024 * 1024

DEFAULT_TARGET_DIM = 64
DEFAULT_COMPRESSION_LEVEL = 6


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class PackFormatError(ValueError):
    """Raised when a CGSPACK1 archive is malformed, corrupt, or unsafe."""


# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class PackHeader:
    version: int
    flags: int
    entry_count: int
    toc_offset: int
    toc_len: int
    toc_crc32: int
    reserved: int = 0


@dataclasses.dataclass(frozen=True)
class TocEntry:
    object_id: str
    level: int
    field: str
    codec: int
    dtype: int
    dims: tuple[int, int, int]
    payload_offset: int
    compressed_len: int
    raw_len: int
    raw_crc32: int

    @property
    def sort_key(self) -> tuple[bytes, int, bytes]:
        return (self.object_id.encode("utf-8"), self.level, self.field.encode("utf-8"))

    @property
    def key(self) -> str:
        return canonical_key(self.object_id, self.level, self.field)

    @property
    def codec_name(self) -> str:
        return CODEC_ID_TO_NAME.get(self.codec, f"unknown({self.codec})")

    @property
    def dtype_name(self) -> str:
        return DTYPE_ID_TO_NAME.get(self.dtype, f"unknown({self.dtype})")

    @property
    def channels(self) -> int:
        voxel_count = self.dims[0] * self.dims[1] * self.dims[2]
        if self.dtype == DTYPE_U8:
            return 1
        if self.dtype == DTYPE_BYTES and voxel_count > 0 and self.raw_len % voxel_count == 0:
            ch = self.raw_len // voxel_count
            if ch in (1, 2, 3, 4):
                return ch
        return 1

    @property
    def shape(self) -> tuple[int, ...]:
        if self.dtype == DTYPE_U8:
            return self.dims
        ch = self.channels
        if ch == 1:
            return self.dims
        return (*self.dims, ch)


@dataclasses.dataclass(frozen=True)
class VolumeItem:
    """In-memory volume cube to be downsampled and packed."""

    object_id: str
    cube: np.ndarray
    level: int = 0
    field: str = "density"

    @property
    def canonical_key(self) -> str:
        return canonical_key(self.object_id, self.level, self.field)

    @property
    def sort_key(self) -> tuple[bytes, int, bytes]:
        obj, lvl, fld = validate_key_parts(self.object_id, self.level, self.field)
        return (obj.encode("utf-8"), lvl, fld.encode("utf-8"))


@dataclasses.dataclass(frozen=True)
class ObjectBuildReport:
    key: str
    object_id: str
    level: int
    field: str
    source_shape: tuple[int, ...]
    preview_shape: tuple[int, ...]
    source_raw_bytes: int
    preview_raw_bytes: int
    compressed_bytes: int
    codec: str
    dtype: str
    raw_crc32: int
    downsample_ratio: float
    codec_compression_ratio: float
    overall_compression_ratio: float

    def to_dict(self) -> dict[str, object]:
        return {
            "key": self.key,
            "object_id": self.object_id,
            "level": self.level,
            "field": self.field,
            "source_shape": list(self.source_shape),
            "preview_shape": list(self.preview_shape),
            "source_raw_bytes": self.source_raw_bytes,
            "preview_raw_bytes": self.preview_raw_bytes,
            "compressed_bytes": self.compressed_bytes,
            "codec": self.codec,
            "dtype": self.dtype,
            "raw_crc32": f"0x{self.raw_crc32:08x}",
            "downsample_ratio": round(self.downsample_ratio, 4),
            "codec_compression_ratio": round(self.codec_compression_ratio, 4),
            "overall_compression_ratio": round(self.overall_compression_ratio, 4),
        }


@dataclasses.dataclass(frozen=True)
class PackBuildReport:
    output_path: str
    codec: str
    compression_level: int
    target_dim: int
    entry_count: int
    header_bytes: int
    toc_bytes: int
    payload_bytes: int
    pack_total_bytes: int
    total_source_raw_bytes: int
    total_preview_raw_bytes: int
    downsample_ratio: float
    codec_compression_ratio: float
    overall_compression_ratio: float
    archive_overall_ratio: float
    objects: tuple[ObjectBuildReport, ...]

    def to_dict(self) -> dict[str, object]:
        return {
            "format": MAGIC.decode("ascii"),
            "version": FORMAT_VERSION,
            "output_path": self.output_path,
            "codec": self.codec,
            "compression_level": self.compression_level,
            "target_dim": self.target_dim,
            "entry_count": self.entry_count,
            "header_bytes": self.header_bytes,
            "toc_bytes": self.toc_bytes,
            "payload_bytes": self.payload_bytes,
            "pack_total_bytes": self.pack_total_bytes,
            "total_source_raw_bytes": self.total_source_raw_bytes,
            "total_preview_raw_bytes": self.total_preview_raw_bytes,
            "downsample_ratio": round(self.downsample_ratio, 4),
            "codec_compression_ratio": round(self.codec_compression_ratio, 4),
            "overall_compression_ratio": round(self.overall_compression_ratio, 4),
            "archive_overall_ratio": round(self.archive_overall_ratio, 4),
            "objects": [obj.to_dict() for obj in self.objects],
        }


@dataclasses.dataclass(frozen=True)
class PackVerifyReport:
    pack_path: str
    valid: bool
    entry_count: int
    pack_total_bytes: int
    total_preview_raw_bytes: int
    total_compressed_bytes: int
    codec_compression_ratio: float
    lookup_iterations: int
    mean_lookup_us: float
    p95_lookup_us: float
    max_lookup_us: float
    objects: tuple[dict[str, object], ...]

    def to_dict(self) -> dict[str, object]:
        return {
            "format": MAGIC.decode("ascii"),
            "version": FORMAT_VERSION,
            "pack_path": self.pack_path,
            "valid": self.valid,
            "entry_count": self.entry_count,
            "pack_total_bytes": self.pack_total_bytes,
            "total_preview_raw_bytes": self.total_preview_raw_bytes,
            "total_compressed_bytes": self.total_compressed_bytes,
            "codec_compression_ratio": round(self.codec_compression_ratio, 4),
            "lookup_benchmark": {
                "iterations": self.lookup_iterations,
                "mean_us": round(self.mean_lookup_us, 3),
                "p95_us": round(self.p95_lookup_us, 3),
                "max_us": round(self.max_lookup_us, 3),
            },
            "objects": list(self.objects),
        }


# ---------------------------------------------------------------------------
# Key helpers & downsampling
# ---------------------------------------------------------------------------


def validate_key_parts(object_id: str, level: int = 0, field: str = "density") -> tuple[str, int, str]:
    """Validate and return canonical ``(object_id, level, field)`` tuple."""
    if not isinstance(object_id, str) or not isinstance(field, str):
        raise ValueError("object_id and field must be strings")
    if isinstance(level, bool) or not isinstance(level, int):
        raise ValueError(f"level must be an integer, got {level!r}")
    obj = object_id.strip()
    fld = field.strip()
    if not obj or not fld:
        raise ValueError("object_id and field must be non-empty strings")
    if "\x00" in obj or "\x00" in fld:
        raise ValueError("object_id and field must not contain NUL bytes")
    if len(obj.encode("utf-8")) > MAX_KEY_PART_BYTES:
        raise ValueError(f"object_id exceeds {MAX_KEY_PART_BYTES} UTF-8 bytes")
    if len(fld.encode("utf-8")) > MAX_KEY_PART_BYTES:
        raise ValueError(f"field exceeds {MAX_KEY_PART_BYTES} UTF-8 bytes")
    if level < 0 or level > 0xFFFF:
        raise ValueError(f"level must be in [0, 65535], got {level}")
    return obj, int(level), fld


def canonical_key(object_id: str, level: int = 0, field: str = "density") -> str:
    """Return human-readable canonical key ``{object_id}/L{level}/{field}``."""
    obj, lvl, fld = validate_key_parts(object_id, level, field)
    return f"{obj}/L{lvl}/{fld}"


def _atomic_write_bytes(path: Path, chunks: Sequence[bytes]) -> None:
    """Atomically write ``chunks`` to ``path`` via a unique sibling temp file + fsync."""
    raw_path = str(path)
    if not raw_path.strip() or "\x00" in raw_path:
        raise ValueError(f"invalid output path: {path!r}")
    out_path = Path(path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=out_path.parent, prefix=f".{out_path.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            for chunk in chunks:
                fh.write(chunk)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, out_path)
    except Exception:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def parse_canonical_key(key: str) -> tuple[str, int, str]:
    """Parse ``{object_id}/L{level}/{field}`` into ``(object_id, level, field)``."""
    if not isinstance(key, str):
        raise ValueError(f"canonical key must be a string, got {type(key).__name__}")
    parts = key.rsplit("/", 2)
    if (
        len(parts) != 3
        or not parts[1].startswith("L")
        or len(parts[1]) < 2
        or not (parts[1][1:].isascii() and parts[1][1:].isdigit())
    ):
        raise ValueError(f"invalid canonical key {key!r}; expected '{{object_id}}/L{{level}}/{{field}}'")
    level = int(parts[1][1:])
    return validate_key_parts(parts[0], level, parts[2])


def _validate_cube(cube: np.ndarray) -> tuple[np.ndarray, int]:
    """Validate and return C-contiguous uint8 volume array and channel count.

    Accepts 3D scalar cubes ``(D, H, W)`` (channels=1) and 4D multi-channel
    cubes ``(D, H, W, C)`` with ``C in (2, 3, 4)``. Rejects 4D singleton-channel
    cubes ``(D, H, W, 1)`` so round-trips never silently change array rank.
    """
    arr = np.asarray(cube)
    if arr.dtype != np.uint8:
        raise ValueError(f"expected uint8 volume cube, got dtype={arr.dtype}")
    if arr.ndim == 3:
        channels = 1
    elif arr.ndim == 4:
        channels = int(arr.shape[3])
        if channels == 1:
            raise ValueError(
                "4D singleton-channel cube (D, H, W, 1) is not supported; "
                "squeeze to 3D (D, H, W) to preserve rank on round-trip"
            )
        if channels not in (2, 3, 4):
            raise ValueError(f"expected 2..4 channels for 4D cube, got {channels}")
    else:
        raise ValueError(
            f"expected 3D (D,H,W) or 4D (D,H,W,C) volume cube, got shape={arr.shape}"
        )
    if any(dim <= 0 for dim in arr.shape[:3]):
        raise ValueError(f"volume spatial dimensions must be positive, got {arr.shape}")
    return np.ascontiguousarray(arr), channels


def downsample_2x2x2(cube: np.ndarray) -> np.ndarray:
    """Downsample a uint8 3D or 4D RGBA cube by 2x2x2 via exact integer block averaging.

    Uses uint32 accumulation with deterministic half-up rounding ``(sum + 4) // 8``
    so results are bit-exact across platforms and preserve constant fields.
    """
    arr, channels = _validate_cube(cube)
    dx, dy, dz = arr.shape[:3]
    if (dx % 2) or (dy % 2) or (dz % 2):
        raise ValueError(f"spatial dimensions must be even for 2x2x2 averaging, got {arr.shape}")
    if arr.ndim == 3:
        blocks = arr.reshape(dx // 2, 2, dy // 2, 2, dz // 2, 2)
        summed = blocks.sum(axis=(1, 3, 5), dtype=np.uint32)
    else:
        blocks = arr.reshape(dx // 2, 2, dy // 2, 2, dz // 2, 2, channels)
        summed = blocks.sum(axis=(1, 3, 5), dtype=np.uint32)
    return ((summed + 4) >> 3).astype(np.uint8)


def downsample_volume(cube: np.ndarray, target_dim: int = DEFAULT_TARGET_DIM) -> np.ndarray:
    """Downsample a u8/RGBA volume cube to ``target_dim^3`` via 2x2x2 block averaging.

    For standard ``256^3`` inputs and ``target_dim=64``, performs two exact
    ``2x2x2`` spatial block-averaging stages (``256 -> 128 -> 64``).
    If the input is already ``target_dim^3``, returns a contiguous uint8 copy.
    """
    if isinstance(target_dim, bool) or not isinstance(target_dim, int) or target_dim <= 0 or target_dim > 0xFFFF:
        raise ValueError(f"target_dim must be in [1, 65535], got {target_dim}")
    arr, channels = _validate_cube(cube)
    dx, dy, dz = arr.shape[:3]
    if not (dx == dy == dz):
        raise ValueError(f"expected cubic volume (N,N,N[,C]), got shape={arr.shape}")
    if dx < target_dim:
        raise ValueError(f"cannot downsample {dx}^3 cube to larger target {target_dim}^3")
    if dx == target_dim:
        return arr.copy()
    if dx % target_dim != 0:
        raise ValueError(
            f"source dim {dx} must be an exact multiple of target_dim {target_dim}"
        )

    factor = dx // target_dim
    # Prefer chained 2x2x2 passes when factor is a power of two (e.g., 256 -> 128 -> 64).
    if factor & (factor - 1) == 0:
        out = arr
        while out.shape[0] > target_dim:
            out = downsample_2x2x2(out)
        return np.ascontiguousarray(out)

    # General integer block factor fallback with exact half-up integer rounding.
    block_voxels = factor * factor * factor
    half = block_voxels // 2
    if arr.ndim == 3:
        blocks = arr.reshape(target_dim, factor, target_dim, factor, target_dim, factor)
        summed = blocks.sum(axis=(1, 3, 5), dtype=np.uint64)
    else:
        blocks = arr.reshape(
            target_dim, factor, target_dim, factor, target_dim, factor, channels
        )
        summed = blocks.sum(axis=(1, 3, 5), dtype=np.uint64)
    return np.ascontiguousarray(((summed + half) // block_voxels).astype(np.uint8))


# ---------------------------------------------------------------------------
# Compression helpers
# ---------------------------------------------------------------------------


def compress_payload(raw_bytes: bytes, codec: int, level: int = DEFAULT_COMPRESSION_LEVEL) -> bytes:
    """Deterministically compress ``raw_bytes`` using the selected codec."""
    if not isinstance(raw_bytes, (bytes, bytearray, memoryview)):
        raise ValueError(f"raw_bytes must be bytes-like, got {type(raw_bytes).__name__}")
    if isinstance(codec, bool) or not isinstance(codec, int):
        raise ValueError(f"unsupported codec id: {codec!r}")
    if isinstance(level, bool) or not isinstance(level, int) or not (0 <= level <= 9):
        raise ValueError(f"compression_level must be an integer in [0, 9], got {level!r}")
    if codec == CODEC_NONE:
        return bytes(raw_bytes)
    if codec == CODEC_ZLIB:
        return zlib.compress(raw_bytes, level=level)
    raise ValueError(f"unsupported codec id: {codec}")


def decompress_payload(compressed_bytes: bytes, codec: int, expected_raw_len: int) -> bytes:
    """Decompress payload with bounded output length and trailing-byte rejection."""
    if not isinstance(compressed_bytes, (bytes, bytearray, memoryview)):
        raise PackFormatError(f"compressed_bytes must be bytes-like, got {type(compressed_bytes).__name__}")
    if isinstance(codec, bool) or not isinstance(codec, int):
        raise PackFormatError(f"unsupported codec id: {codec!r}")
    if isinstance(expected_raw_len, bool) or not isinstance(expected_raw_len, int):
        raise PackFormatError(f"expected_raw_len must be an integer, got {expected_raw_len!r}")
    if len(compressed_bytes) > MAX_ENTRY_COMPRESSED_BYTES:
        raise PackFormatError(
            f"entry compressed_len {len(compressed_bytes)} exceeds safety limit {MAX_ENTRY_COMPRESSED_BYTES}"
        )
    if expected_raw_len < 0 or expected_raw_len > MAX_ENTRY_RAW_BYTES:
        raise PackFormatError(
            f"entry raw_len {expected_raw_len} exceeds safety limit {MAX_ENTRY_RAW_BYTES}"
        )
    if codec == CODEC_NONE:
        raw = bytes(compressed_bytes)
    elif codec == CODEC_ZLIB:
        try:
            decompressor = zlib.decompressobj()
            raw = decompressor.decompress(compressed_bytes, expected_raw_len + 1)
            if not decompressor.eof or decompressor.unconsumed_tail:
                raise PackFormatError(
                    f"zlib payload expanded beyond declared raw_len={expected_raw_len}"
                )
            if decompressor.unused_data:
                raise PackFormatError(
                    f"zlib payload contains {len(decompressor.unused_data)} trailing bytes after stream end"
                )
            raw += decompressor.flush()
        except zlib.error as exc:
            raise PackFormatError(f"corrupt zlib payload: {exc}") from exc
    else:
        raise PackFormatError(f"unsupported codec id: {codec}")

    if len(raw) != expected_raw_len:
        raise PackFormatError(
            f"decompressed size mismatch: expected {expected_raw_len}, got {len(raw)}"
        )
    return raw


def _crc32(data: bytes | memoryview) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


def serialize_toc(entries: Sequence[TocEntry]) -> bytes:
    """Serialize TOC entries in the exact binary wire layout of Rust ``cgs-core::packfile``."""
    out = bytearray()
    for entry in entries:
        obj_bytes = entry.object_id.encode("utf-8")
        fld_bytes = entry.field.encode("utf-8")
        out.extend(_U16_STRUCT.pack(len(obj_bytes)))
        out.extend(obj_bytes)
        out.extend(_U16_STRUCT.pack(entry.level))
        out.extend(_U16_STRUCT.pack(len(fld_bytes)))
        out.extend(fld_bytes)
        out.extend(
            TOC_TAIL_STRUCT.pack(
                entry.codec,
                entry.dtype,
                entry.dims[0],
                entry.dims[1],
                entry.dims[2],
                entry.payload_offset,
                entry.compressed_len,
                entry.raw_len,
                entry.raw_crc32,
            )
        )
    return bytes(out)


# ---------------------------------------------------------------------------
# Writer (builder)
# ---------------------------------------------------------------------------


def build_pack(
    items: Sequence[VolumeItem],
    output_path: str | os.PathLike[str],
    *,
    target_dim: int = DEFAULT_TARGET_DIM,
    codec: str = "zlib",
    compression_level: int = DEFAULT_COMPRESSION_LEVEL,
) -> PackBuildReport:
    """Downsample ``items`` to ``target_dim^3`` and write a deterministic CGSPACK1 archive."""
    if codec not in CODEC_NAME_TO_ID:
        raise ValueError(f"unknown codec {codec!r}; expected one of {sorted(CODEC_NAME_TO_ID)}")
    if isinstance(target_dim, bool) or not isinstance(target_dim, int) or not (1 <= target_dim <= 0xFFFF):
        raise ValueError(f"target_dim must be in [1, 65535], got {target_dim!r}")
    if isinstance(compression_level, bool) or not isinstance(compression_level, int) or not (0 <= compression_level <= 9):
        raise ValueError(f"compression_level must be in [0, 9], got {compression_level}")
    if len(items) > MAX_ENTRIES:
        raise ValueError(f"entry count {len(items)} exceeds MAX_ENTRIES={MAX_ENTRIES}")
    raw_out = str(output_path)
    if not raw_out.strip() or "\x00" in raw_out:
        raise ValueError(f"invalid output_path: {output_path!r}")

    codec_id = CODEC_NAME_TO_ID[codec]

    # Sort deterministically by (object_id_utf8, level_u16, field_utf8) — identical to Rust PackKey Ord.
    keyed: list[tuple[tuple[bytes, int, bytes], str, int, str, VolumeItem]] = []
    seen_keys: set[tuple[bytes, int, bytes]] = set()
    for item in items:
        obj, lvl, fld = validate_key_parts(item.object_id, item.level, item.field)
        skey = (obj.encode("utf-8"), lvl, fld.encode("utf-8"))
        if skey in seen_keys:
            raise ValueError(f"duplicate canonical key in pack: {canonical_key(obj, lvl, fld)!r}")
        seen_keys.add(skey)
        keyed.append((skey, obj, lvl, fld, item))
    keyed.sort(key=lambda row: row[0])

    payload_cursor = HEADER_SIZE
    payload_chunks: list[bytes] = []
    toc_entries: list[TocEntry] = []
    object_reports: list[ObjectBuildReport] = []

    for _skey, obj, lvl, fld, item in keyed:
        src_arr, _ = _validate_cube(item.cube)
        preview = downsample_volume(src_arr, target_dim=target_dim)
        _, channels = _validate_cube(preview)
        raw_bytes = preview.tobytes(order="C")
        raw_len = len(raw_bytes)
        if raw_len > MAX_ENTRY_RAW_BYTES:
            raise ValueError(
                f"preview entry {canonical_key(obj, lvl, fld)!r} raw size {raw_len} exceeds safety limit"
            )
        raw_crc = _crc32(raw_bytes)
        compressed = compress_payload(raw_bytes, codec_id, level=compression_level)
        comp_len = len(compressed)
        if comp_len > MAX_ENTRY_COMPRESSED_BYTES:
            raise ValueError(
                f"preview entry {canonical_key(obj, lvl, fld)!r} compressed size {comp_len} exceeds safety limit"
            )

        # Scalar 3D u8 cubes use PackDtype::U8 (compatible with Rust read_u8_volume).
        # Multi-channel (e.g. RGBA) u8 cubes use PackDtype::Bytes so Rust PackfileReader
        # accepts dims=[D, H, W] with raw_len=D*H*W*C without DimensionMismatch.
        dtype = DTYPE_U8 if channels == 1 else DTYPE_BYTES
        dims = (int(preview.shape[0]), int(preview.shape[1]), int(preview.shape[2]))

        toc_entries.append(
            TocEntry(
                object_id=obj,
                level=lvl,
                field=fld,
                codec=codec_id,
                dtype=dtype,
                dims=dims,
                payload_offset=payload_cursor,
                compressed_len=comp_len,
                raw_len=raw_len,
                raw_crc32=raw_crc,
            )
        )
        payload_chunks.append(compressed)
        payload_cursor += comp_len

        src_bytes = int(src_arr.nbytes)
        object_reports.append(
            ObjectBuildReport(
                key=canonical_key(obj, lvl, fld),
                object_id=obj,
                level=lvl,
                field=fld,
                source_shape=src_arr.shape,
                preview_shape=preview.shape,
                source_raw_bytes=src_bytes,
                preview_raw_bytes=raw_len,
                compressed_bytes=comp_len,
                codec=codec,
                dtype=DTYPE_ID_TO_NAME[dtype],
                raw_crc32=raw_crc,
                downsample_ratio=(src_bytes / raw_len) if raw_len else 0.0,
                codec_compression_ratio=(raw_len / comp_len) if comp_len else 0.0,
                overall_compression_ratio=(src_bytes / comp_len) if comp_len else 0.0,
            )
        )

    toc_offset = payload_cursor
    toc_bytes = serialize_toc(toc_entries)
    toc_len = len(toc_bytes)
    if toc_len > MAX_TOC_BYTES:
        raise ValueError(f"serialized TOC length {toc_len} exceeds MAX_TOC_BYTES={MAX_TOC_BYTES}")
    toc_crc32 = _crc32(toc_bytes)
    total_file_size = toc_offset + toc_len

    header_bytes = HEADER_STRUCT.pack(
        MAGIC,
        FORMAT_VERSION,
        0,  # flags
        len(toc_entries),
        toc_offset,
        toc_len,
        toc_crc32,
        0,  # reserved
    )
    if len(header_bytes) != HEADER_SIZE:
        raise PackFormatError(f"internal error: header size {len(header_bytes)} != {HEADER_SIZE}")

    out_path = Path(raw_out)
    _atomic_write_bytes(out_path, [header_bytes, *payload_chunks, toc_bytes])

    total_src = sum(o.source_raw_bytes for o in object_reports)
    total_prev = sum(o.preview_raw_bytes for o in object_reports)
    total_comp = sum(o.compressed_bytes for o in object_reports)

    return PackBuildReport(
        output_path=str(out_path),
        codec=codec,
        compression_level=compression_level,
        target_dim=target_dim,
        entry_count=len(toc_entries),
        header_bytes=HEADER_SIZE,
        toc_bytes=toc_len,
        payload_bytes=total_comp,
        pack_total_bytes=total_file_size,
        total_source_raw_bytes=total_src,
        total_preview_raw_bytes=total_prev,
        downsample_ratio=(total_src / total_prev) if total_prev else 0.0,
        codec_compression_ratio=(total_prev / total_comp) if total_comp else 0.0,
        overall_compression_ratio=(total_src / total_comp) if total_comp else 0.0,
        archive_overall_ratio=(total_src / total_file_size) if total_file_size else 0.0,
        objects=tuple(object_reports),
    )


# ---------------------------------------------------------------------------
# Reader & Verifier (O(log N) binary-search TOC lookup over validated index)
# ---------------------------------------------------------------------------


class PackReader:
    """Zero-copy mmap reader for canonical CGSPACK1 archives with O(log N) binary-search TOC."""

    def __init__(self, path: str | os.PathLike[str]) -> None:
        raw_path = str(path)
        if not raw_path.strip() or "\x00" in raw_path:
            raise ValueError(f"invalid pack path: {path!r}")
        self.path = Path(raw_path)
        if not stat.S_ISREG(self.path.stat().st_mode):
            raise PackFormatError(f"pack path is not a regular file: {self.path}")
        self._fh = self.path.open("rb")
        self._mm = None
        self._buf = None
        try:
            st = os.fstat(self._fh.fileno())
            if not stat.S_ISREG(st.st_mode):
                raise PackFormatError(f"pack path is not a regular file: {self.path}")
            self._file_size = st.st_size
            if self._file_size < HEADER_SIZE:
                raise PackFormatError(
                    f"file too small ({self._file_size} bytes) to contain {HEADER_SIZE}-byte CGSPACK1 header"
                )
            self._mm = mmap.mmap(self._fh.fileno(), 0, access=mmap.ACCESS_READ)
            self._buf = memoryview(self._mm)
            self.header = self._parse_and_validate_header()
            self._entries: list[TocEntry] = self._parse_and_validate_toc()
            self._sort_keys: list[tuple[bytes, int, bytes]] = [e.sort_key for e in self._entries]
        except Exception:
            self.close()
            raise

    def __enter__(self) -> PackReader:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def close(self) -> None:
        if hasattr(self, "_buf") and self._buf is not None:
            self._buf.release()
            self._buf = None  # type: ignore[assignment]
        if hasattr(self, "_mm") and self._mm is not None:
            self._mm.close()
            self._mm = None  # type: ignore[assignment]
        if hasattr(self, "_fh") and self._fh is not None:
            self._fh.close()
            self._fh = None  # type: ignore[assignment]

    def _parse_and_validate_header(self) -> PackHeader:
        (
            magic,
            version,
            flags,
            entry_count,
            toc_offset,
            toc_len,
            toc_crc32,
            reserved,
        ) = HEADER_STRUCT.unpack_from(self._buf, 0)

        if magic != MAGIC:
            raise PackFormatError(f"invalid magic: expected {MAGIC!r}, got {magic!r}")
        if version != FORMAT_VERSION:
            raise PackFormatError(f"unsupported CGSPACK1 version: {version}")
        if flags != 0:
            raise PackFormatError(f"unsupported CGSPACK1 header flags: 0x{flags:04x}")
        if reserved != 0:
            raise PackFormatError(f"non-zero reserved header field: 0x{reserved:08x}")
        if entry_count > MAX_ENTRIES:
            raise PackFormatError(f"entry_count {entry_count} exceeds MAX_ENTRIES={MAX_ENTRIES}")
        if toc_len > MAX_TOC_BYTES:
            raise PackFormatError(f"toc_len {toc_len} exceeds MAX_TOC_BYTES={MAX_TOC_BYTES}")
        if toc_offset < HEADER_SIZE:
            raise PackFormatError(f"toc_offset {toc_offset} overlaps {HEADER_SIZE}-byte header")
        toc_end = toc_offset + toc_len
        if toc_end != self._file_size:
            raise PackFormatError(
                f"file size mismatch (truncated or trailing bytes): "
                f"toc_end={toc_end}, actual file_size={self._file_size}"
            )

        with self._buf[toc_offset:toc_end] as toc_slice:
            computed_toc_crc = _crc32(toc_slice)
        if computed_toc_crc != toc_crc32:
            raise PackFormatError(
                f"TOC CRC32 mismatch: expected 0x{toc_crc32:08x}, computed 0x{computed_toc_crc:08x}"
            )
        return PackHeader(
            version=version,
            flags=flags,
            entry_count=entry_count,
            toc_offset=toc_offset,
            toc_len=toc_len,
            toc_crc32=toc_crc32,
            reserved=reserved,
        )

    def _parse_and_validate_toc(self) -> list[TocEntry]:
        toc_start = self.header.toc_offset
        toc_end = toc_start + self.header.toc_len
        with self._buf[toc_start:toc_end] as toc_view:
            toc_bytes = bytes(toc_view)
        toc_len = len(toc_bytes)
        pos = 0
        entries: list[TocEntry] = []
        prev_sort_key: tuple[bytes, int, bytes] | None = None
        ranges: list[tuple[int, int, str]] = []

        for idx in range(self.header.entry_count):
            if pos + 2 > toc_len:
                raise PackFormatError(f"truncated TOC reading object_id length at entry {idx}")
            (obj_len,) = _U16_STRUCT.unpack_from(toc_bytes, pos)
            pos += 2
            if obj_len == 0 or obj_len > MAX_KEY_PART_BYTES or pos + obj_len > toc_len:
                raise PackFormatError(f"invalid object_id length {obj_len} at TOC entry {idx}")
            obj_bytes = toc_bytes[pos : pos + obj_len]
            pos += obj_len
            try:
                object_id = obj_bytes.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise PackFormatError(f"non-UTF-8 object_id at TOC entry {idx}") from exc
            if "\0" in object_id:
                raise PackFormatError(f"object_id at TOC entry {idx} contains NUL byte")

            if pos + 4 > toc_len:
                raise PackFormatError(f"truncated TOC reading level/field_len at entry {idx}")
            (level,) = _U16_STRUCT.unpack_from(toc_bytes, pos)
            pos += 2
            (fld_len,) = _U16_STRUCT.unpack_from(toc_bytes, pos)
            pos += 2
            if fld_len == 0 or fld_len > MAX_KEY_PART_BYTES or pos + fld_len > toc_len:
                raise PackFormatError(f"invalid field length {fld_len} at TOC entry {idx}")
            fld_bytes = toc_bytes[pos : pos + fld_len]
            pos += fld_len
            try:
                field = fld_bytes.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise PackFormatError(f"non-UTF-8 field at TOC entry {idx}") from exc
            if "\0" in field:
                raise PackFormatError(f"field at TOC entry {idx} contains NUL byte")

            if pos + TOC_TAIL_SIZE > toc_len:
                raise PackFormatError(f"truncated TOC tail at entry {idx}")
            (
                codec,
                dtype,
                dx,
                dy,
                dz,
                offset,
                comp_len,
                raw_len,
                raw_crc32,
            ) = TOC_TAIL_STRUCT.unpack_from(toc_bytes, pos)
            pos += TOC_TAIL_SIZE

            if codec not in CODEC_ID_TO_NAME:
                raise PackFormatError(f"unsupported codec id {codec} at TOC entry {idx}")
            if dtype not in DTYPE_ID_TO_NAME:
                raise PackFormatError(f"unsupported dtype id {dtype} at TOC entry {idx}")

            skey = (obj_bytes, level, fld_bytes)
            if prev_sort_key is not None:
                if skey == prev_sort_key:
                    raise PackFormatError(f"duplicate TOC key at entry {idx}: ({object_id!r}, {level}, {field!r})")
                if skey < prev_sort_key:
                    raise PackFormatError(f"TOC is not strictly sorted at entry {idx}")
            prev_sort_key = skey

            if raw_len > MAX_ENTRY_RAW_BYTES:
                raise PackFormatError(f"entry {idx} raw_len {raw_len} exceeds limit")
            if comp_len > MAX_ENTRY_COMPRESSED_BYTES:
                raise PackFormatError(f"entry {idx} compressed_len {comp_len} exceeds limit")
            if codec == CODEC_NONE and comp_len != raw_len:
                raise PackFormatError(
                    f"uncompressed entry {idx} has compressed_len {comp_len} != raw_len {raw_len}"
                )
            if codec == CODEC_ZLIB and raw_len > 0 and comp_len == 0:
                raise PackFormatError(
                    f"zlib entry {idx} has non-zero raw_len {raw_len} with zero compressed_len"
                )
            if dx == 0 or dy == 0 or dz == 0:
                raise PackFormatError(
                    f"entry {idx} dtype {DTYPE_ID_TO_NAME[dtype]} requires non-zero dims, got {(dx, dy, dz)}"
                )
            if dtype != DTYPE_BYTES:
                expected_bytes = dx * dy * dz * DTYPE_ELEM_SIZE[dtype]
                if raw_len != expected_bytes:
                    raise PackFormatError(
                        f"entry {idx} dtype {DTYPE_ID_TO_NAME[dtype]} dims {(dx, dy, dz)} "
                        f"expects {expected_bytes} bytes, TOC has {raw_len}"
                    )

            if offset < HEADER_SIZE:
                raise PackFormatError(f"entry {idx} offset {offset} overlaps header")
            end = offset + comp_len
            if end > self.header.toc_offset:
                raise PackFormatError(
                    f"entry {idx} payload range [{offset}, {end}) exceeds toc_offset {self.header.toc_offset}"
                )
            ranges.append((offset, end, f"{object_id}/L{level}/{field}"))

            entries.append(
                TocEntry(
                    object_id=object_id,
                    level=level,
                    field=field,
                    codec=codec,
                    dtype=dtype,
                    dims=(dx, dy, dz),
                    payload_offset=offset,
                    compressed_len=comp_len,
                    raw_len=raw_len,
                    raw_crc32=raw_crc32,
                )
            )

        if pos != toc_len:
            raise PackFormatError(f"TOC has {toc_len - pos} trailing unconsumed bytes")

        # Verify non-overlapping payload ranges.
        ranges.sort(key=lambda r: (r[0], r[1]))
        for i in range(1, len(ranges)):
            prev_start, prev_end, prev_k = ranges[i - 1]
            cur_start, _cur_end, cur_k = ranges[i]
            if cur_start < prev_end:
                raise PackFormatError(
                    f"overlapping payload ranges: {prev_k!r} [{prev_start}, {prev_end}) "
                    f"and {cur_k!r} starting at {cur_start}"
                )

        return entries

    def lookup(
        self,
        key_or_object_id: str | tuple[str, int, str],
        level: int | None = None,
        field: str | None = None,
    ) -> TocEntry | None:
        """O(log N) binary-search lookup by ``(object_id, level, field)`` or ``object_id/L{level}/field``."""
        if (level is None) != (field is None):
            raise ValueError("level and field must both be provided or both omitted")
        if level is not None and field is not None:
            if not isinstance(key_or_object_id, str) or not isinstance(field, str):
                raise TypeError("object_id and field must be str when level and field are provided")
            if isinstance(level, bool) or not isinstance(level, int) or not (0 <= level <= 0xFFFF):
                raise ValueError(f"level must be an integer in [0, 65535], got {level!r}")
            target = (key_or_object_id.encode("utf-8"), level, field.encode("utf-8"))
        elif isinstance(key_or_object_id, tuple):
            if len(key_or_object_id) != 3:
                raise ValueError(f"key tuple must have 3 elements (object_id, level, field), got {len(key_or_object_id)}")
            obj, lvl, fld = key_or_object_id
            if not isinstance(obj, str) or not isinstance(fld, str):
                raise TypeError("object_id and field in key tuple must be str")
            if isinstance(lvl, bool) or not isinstance(lvl, int) or not (0 <= lvl <= 0xFFFF):
                raise ValueError(f"level must be an integer in [0, 65535], got {lvl!r}")
            target = (obj.encode("utf-8"), lvl, fld.encode("utf-8"))
        else:
            obj, lvl, fld = parse_canonical_key(key_or_object_id)
            target = (obj.encode("utf-8"), lvl, fld.encode("utf-8"))

        keys = self._sort_keys
        lo = 0
        hi = len(keys) - 1
        while lo <= hi:
            mid = (lo + hi) >> 1
            cand = keys[mid]
            if cand == target:
                return self._entries[mid]
            if cand < target:
                lo = mid + 1
            else:
                hi = mid - 1
        return None

    def iter_entries(self) -> Iterable[TocEntry]:
        return iter(self._entries)

    def read_bytes(
        self,
        key_or_object_id: str | tuple[str, int, str],
        level: int | None = None,
        field: str | None = None,
    ) -> bytes:
        """Look up entry, decompress, verify raw CRC32, and return raw bytes."""
        entry = self.lookup(key_or_object_id, level=level, field=field)
        if entry is None:
            raise KeyError(f"key not found in CGSPACK1 archive: {key_or_object_id!r}")
        return self.read_entry_bytes(entry)

    def read_entry_bytes(self, entry: TocEntry) -> bytes:
        end = entry.payload_offset + entry.compressed_len
        if entry.payload_offset < HEADER_SIZE or end > self.header.toc_offset:
            raise PackFormatError(
                f"entry {entry.key!r} payload range [{entry.payload_offset}, {end}) out of bounds"
            )
        with self._buf[entry.payload_offset : end] as payload_slice:
            comp_bytes = bytes(payload_slice)
        raw_bytes = decompress_payload(comp_bytes, entry.codec, entry.raw_len)
        raw_crc = _crc32(raw_bytes)
        if raw_crc != entry.raw_crc32:
            raise PackFormatError(
                f"raw CRC32 mismatch for {entry.key!r}: "
                f"expected 0x{entry.raw_crc32:08x}, got 0x{raw_crc:08x}"
            )
        return raw_bytes

    def read_cube(
        self,
        key_or_object_id: str | tuple[str, int, str],
        level: int | None = None,
        field: str | None = None,
    ) -> np.ndarray:
        """Look up entry, decompress, verify CRC32, and return uint8 ndarray."""
        entry = self.lookup(key_or_object_id, level=level, field=field)
        if entry is None:
            raise KeyError(f"key not found in CGSPACK1 archive: {key_or_object_id!r}")
        return self.read_entry_cube(entry)

    def read_entry_cube(self, entry: TocEntry) -> np.ndarray:
        if entry.dtype not in (DTYPE_U8, DTYPE_BYTES):
            raise PackFormatError(
                f"entry {entry.key!r} has dtype {entry.dtype_name}, expected u8 or bytes"
            )
        if any(d == 0 for d in entry.dims):
            raise PackFormatError(f"entry {entry.key!r} has zero dimension {entry.dims}")
        voxel_count = entry.dims[0] * entry.dims[1] * entry.dims[2]
        if entry.dtype == DTYPE_U8:
            if entry.raw_len != voxel_count:
                raise PackFormatError(
                    f"entry {entry.key!r} raw_len {entry.raw_len} != dims {voxel_count}"
                )
            shape: tuple[int, ...] = entry.dims
        else:
            if entry.raw_len % voxel_count != 0:
                raise PackFormatError(
                    f"entry {entry.key!r} raw_len {entry.raw_len} is not a multiple of dims {voxel_count}"
                )
            ch = entry.raw_len // voxel_count
            if ch not in (1, 2, 3, 4):
                raise PackFormatError(f"entry {entry.key!r} has unsupported channel count {ch}")
            shape = entry.dims if ch == 1 else (*entry.dims, ch)

        raw_bytes = self.read_entry_bytes(entry)
        return np.frombuffer(raw_bytes, dtype=np.uint8).reshape(shape).copy()


def verify_pack(
    path: str | os.PathLike[str],
    *,
    lookup_iterations: int = 200,
) -> PackVerifyReport:
    """Validate header, sorted TOC, non-overlapping ranges, all CRCs, and TOC lookup speed."""
    if isinstance(lookup_iterations, bool) or not isinstance(lookup_iterations, int) or lookup_iterations < 0:
        raise ValueError(f"lookup_iterations must be a non-negative integer, got {lookup_iterations!r}")
    with PackReader(path) as reader:
        entries = list(reader.iter_entries())
        total_raw = 0
        total_comp = 0
        obj_summaries: list[dict[str, object]] = []

        for entry in entries:
            if any(d == 0 for d in entry.dims):
                raise PackFormatError(f"entry {entry.key!r} has zero dimension {entry.dims}")

            # Full payload decompression + CRC32 verification.
            _ = reader.read_entry_bytes(entry)

            total_raw += entry.raw_len
            total_comp += entry.compressed_len
            obj_summaries.append(
                {
                    "key": entry.key,
                    "object_id": entry.object_id,
                    "level": entry.level,
                    "field": entry.field,
                    "dtype": entry.dtype_name,
                    "shape": list(entry.shape),
                    "codec": entry.codec_name,
                    "preview_raw_bytes": entry.raw_len,
                    "compressed_bytes": entry.compressed_len,
                    "codec_compression_ratio": round(
                        (entry.raw_len / entry.compressed_len) if entry.compressed_len else 0.0, 4
                    ),
                    "raw_crc32": f"0x{entry.raw_crc32:08x}",
                }
            )

        # Microsecond TOC lookup benchmark.
        timings_us: list[float] = []
        iters = max(1, lookup_iterations) if entries else 0
        if entries:
            tuples = [(e.object_id, e.level, e.field) for e in entries]
            n_keys = len(tuples)
            for i in range(iters):
                obj, lvl, fld = tuples[i % n_keys]
                t0 = time.perf_counter_ns()
                found = reader.lookup(obj, lvl, fld)
                t1 = time.perf_counter_ns()
                if found is None:
                    raise PackFormatError(
                        f"binary-search lookup failed for existing key ({obj!r}, {lvl}, {fld!r})"
                    )
                timings_us.append((t1 - t0) / 1_000.0)
            timings_us.sort()
            mean_us = sum(timings_us) / len(timings_us)
            p95_us = timings_us[min(len(timings_us) - 1, int(0.95 * len(timings_us)))]
            max_us = timings_us[-1]
        else:
            mean_us = p95_us = max_us = 0.0

        return PackVerifyReport(
            pack_path=str(reader.path),
            valid=True,
            entry_count=len(entries),
            pack_total_bytes=reader._file_size,
            total_preview_raw_bytes=total_raw,
            total_compressed_bytes=total_comp,
            codec_compression_ratio=(total_raw / total_comp) if total_comp else 0.0,
            lookup_iterations=iters,
            mean_lookup_us=mean_us,
            p95_lookup_us=p95_us,
            max_lookup_us=max_us,
            objects=tuple(obj_summaries),
        )


# ---------------------------------------------------------------------------
# Input loading & synthetic cube generation
# ---------------------------------------------------------------------------


def _infer_raw_shape(byte_len: int, raw_shape: tuple[int, ...] | None) -> tuple[int, ...]:
    if raw_shape is not None:
        if len(raw_shape) not in (3, 4):
            raise ValueError(f"invalid raw_shape {raw_shape!r}; expected (D,H,W) or (D,H,W,C)")
        if any(isinstance(d, bool) or not isinstance(d, int) or d <= 0 for d in raw_shape):
            raise ValueError(f"invalid raw_shape {raw_shape!r}; dimensions must be positive integers")
        if len(raw_shape) == 4 and raw_shape[3] not in (2, 3, 4):
            raise ValueError(f"invalid raw_shape {raw_shape!r}; 4D channel count must be 2, 3, or 4")
        expected = 1
        for d in raw_shape:
            expected *= d
        if expected != byte_len:
            raise ValueError(
                f"raw file size {byte_len} bytes does not match --raw-shape {raw_shape}"
            )
        return raw_shape
    known = {
        256 * 256 * 256: (256, 256, 256),
        256 * 256 * 256 * 4: (256, 256, 256, 4),
        128 * 128 * 128: (128, 128, 128),
        128 * 128 * 128 * 4: (128, 128, 128, 4),
        64 * 64 * 64: (64, 64, 64),
        64 * 64 * 64 * 4: (64, 64, 64, 4),
    }
    if byte_len in known:
        return known[byte_len]
    raise ValueError(
        f"cannot infer shape for raw volume of {byte_len} bytes; pass --raw-shape D,H,W[,C]"
    )


def load_volume_file(
    path: str | os.PathLike[str],
    *,
    object_id: str | None = None,
    level: int = 0,
    field: str = "density",
    raw_shape: tuple[int, ...] | None = None,
) -> list[VolumeItem]:
    """Load one or more uint8 volume cubes from ``.npy``, ``.npz``, or ``.raw``/``.bin``."""
    raw_path = str(path)
    if not raw_path.strip() or "\x00" in raw_path:
        raise ValueError(f"invalid volume path: {path!r}")
    p = Path(raw_path)
    st = p.stat()
    if not stat.S_ISREG(st.st_mode):
        raise ValueError(f"volume path is not a regular file: {p}")
    obj_name = object_id or p.stem
    suffix = p.suffix.lower()

    if suffix == ".npy":
        if st.st_size > MAX_ENTRY_RAW_BYTES + 1024 * 1024:
            raise ValueError(f"npy file {p} size {st.st_size} exceeds safety limit")
        arr = np.load(p, allow_pickle=False)
        return [VolumeItem(object_id=obj_name, cube=arr, level=level, field=field)]
    if suffix == ".npz":
        items: list[VolumeItem] = []
        with np.load(p, allow_pickle=False) as zf:
            zf_zip = getattr(zf, "zip", None)
            if zf_zip is not None:
                for info in zf_zip.infolist():
                    if info.file_size > MAX_ENTRY_RAW_BYTES + 1024 * 1024:
                        raise ValueError(
                            f"npz member {info.filename!r} uncompressed size {info.file_size} exceeds safety limit"
                        )
            for key in sorted(zf.files):
                items.append(VolumeItem(object_id=obj_name, cube=zf[key], level=level, field=key))
        return items
    if suffix in (".raw", ".bin", ".u8"):
        if st.st_size > MAX_ENTRY_RAW_BYTES:
            raise ValueError(
                f"raw volume file {p} size {st.st_size} exceeds safety limit {MAX_ENTRY_RAW_BYTES}"
            )
        data = p.read_bytes()
        shape = _infer_raw_shape(len(data), raw_shape)
        arr = np.frombuffer(data, dtype=np.uint8).reshape(shape).copy()
        return [VolumeItem(object_id=obj_name, cube=arr, level=level, field=field)]
    raise ValueError(f"unsupported volume file extension: {p.suffix!r} ({p})")


def generate_synthetic_halo_cube(
    dim: int = 256,
    *,
    channels: int = 1,
    seed: int = 42,
) -> np.ndarray:
    """Generate a deterministic, realistic sparse radial halo u8/RGBA volume cube."""
    if isinstance(dim, bool) or not isinstance(dim, int) or dim <= 0:
        raise ValueError(f"synthetic cube dim must be positive, got {dim}")
    if isinstance(channels, bool) or not isinstance(channels, int) or channels not in (1, 4):
        raise ValueError(f"synthetic generator supports channels=1 or 4, got {channels}")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"synthetic seed must be an integer, got {seed!r}")
    rng = np.random.default_rng(seed)
    axis = np.linspace(-1.0, 1.0, dim, dtype=np.float32)
    zz, yy, xx = np.meshgrid(axis, axis, axis, indexing="ij")
    r2 = xx * xx + yy * yy + zz * zz
    # Smooth radial CGM density profile + filamentary modulation + sparse vacuum exterior.
    core = np.exp(-r2 * (4.5 + float(rng.uniform(0.0, 2.0))))
    filament = 0.25 * np.exp(-((yy - 0.15 * np.sin(3.0 * xx)) ** 2 + zz * zz) * 14.0)
    field = np.clip(core + filament, 0.0, 1.0)
    field[r2 > 0.72] = 0.0
    base_u8 = np.rint(field * 255.0).astype(np.uint8)
    if channels == 1:
        return np.ascontiguousarray(base_u8)
    rgba = np.zeros((dim, dim, dim, 4), dtype=np.uint8)
    rgba[..., 0] = base_u8
    rgba[..., 1] = np.clip((base_u8.astype(np.uint16) * 3) // 4, 0, 255).astype(np.uint8)
    rgba[..., 2] = np.clip(base_u8.astype(np.uint16) // 2, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.where(base_u8 > 0, np.minimum(255, base_u8.astype(np.uint16) + 24), 0).astype(
        np.uint8
    )
    return np.ascontiguousarray(rgba)


# ---------------------------------------------------------------------------
# CLI formatting & entry point
# ---------------------------------------------------------------------------


def _format_bytes(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.2f} KiB"
    return f"{num_bytes / (1024 * 1024):.2f} MiB"


def format_build_summary(report: PackBuildReport) -> str:
    lines = [
        f"CGSPACK1 archive built: {report.output_path}",
        f"  Entries          : {report.entry_count}",
        f"  Codec / Level    : {report.codec} (level {report.compression_level})",
        f"  Target cube dim  : {report.target_dim}^3",
        f"  Source raw total : {report.total_source_raw_bytes:,} B ({_format_bytes(report.total_source_raw_bytes)})",
        f"  Preview raw total: {report.total_preview_raw_bytes:,} B ({_format_bytes(report.total_preview_raw_bytes)})",
        f"  Archive total    : {report.pack_total_bytes:,} B ({_format_bytes(report.pack_total_bytes)}) "
        f"[header={report.header_bytes} B, toc={report.toc_bytes} B, payloads={report.payload_bytes:,} B]",
        f"  Downsample ratio : {report.downsample_ratio:.2f}x",
        f"  Codec ratio      : {report.codec_compression_ratio:.2f}x",
        f"  Overall ratio    : {report.archive_overall_ratio:.2f}x (payload-only {report.overall_compression_ratio:.2f}x)",
        "",
        "Per-object byte breakdown:",
    ]
    for obj in report.objects:
        lines.append(
            f"  - {obj.key}: src={obj.source_raw_bytes:,} B -> "
            f"preview={obj.preview_raw_bytes:,} B -> "
            f"packed={obj.compressed_bytes:,} B "
            f"(codec {obj.codec_compression_ratio:.2f}x, overall {obj.overall_compression_ratio:.2f}x)"
        )
    return "\n".join(lines)


def format_verify_summary(report: PackVerifyReport) -> str:
    lines = [
        f"CGSPACK1 verify OK: {report.pack_path}",
        f"  Entries          : {report.entry_count}",
        f"  Archive bytes    : {report.pack_total_bytes:,} B ({_format_bytes(report.pack_total_bytes)})",
        f"  Preview raw bytes: {report.total_preview_raw_bytes:,} B",
        f"  Codec ratio      : {report.codec_compression_ratio:.2f}x",
        f"  TOC lookup ({report.lookup_iterations}x): "
        f"mean={report.mean_lookup_us:.2f} us, p95={report.p95_lookup_us:.2f} us, max={report.max_lookup_us:.2f} us",
    ]
    return "\n".join(lines)


def _parse_raw_shape(spec: str | None) -> tuple[int, ...] | None:
    if not spec:
        return None
    tokens = [x.strip() for x in spec.split(",")]
    if any(not tok for tok in tokens):
        raise ValueError(f"invalid --raw-shape {spec!r}; expected D,H,W or D,H,W,C")
    parts = [int(tok) for tok in tokens]
    if len(parts) not in (3, 4) or any(p <= 0 for p in parts):
        raise ValueError(f"invalid --raw-shape {spec!r}; expected D,H,W or D,H,W,C")
    if len(parts) == 4 and parts[3] not in (2, 3, 4):
        raise ValueError(f"invalid --raw-shape {spec!r}; 4D channel count must be 2, 3, or 4")
    return tuple(parts)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Build or verify deterministic CGSPACK1 64^3 offline preview volume packs."
    )
    parser.add_argument(
        "--verify",
        metavar="PACK_PATH",
        help="Verify an existing CGSPACK1 archive (header/TOC/payload CRCs + microsecond TOC lookup).",
    )
    parser.add_argument(
        "--lookup-iters",
        type=int,
        default=200,
        help="Number of TOC binary-search lookup iterations during --verify (default: 200).",
    )
    parser.add_argument(
        "--input",
        action="append",
        default=[],
        help="Input volume file (.npy, .npz, .raw, .bin) or directory of volume files. Repeatable.",
    )
    parser.add_argument(
        "--manifest",
        help="Optional JSON manifest listing objects: [{object_id, path, level?, field?}].",
    )
    parser.add_argument(
        "--synthetic",
        type=int,
        default=0,
        help="Generate N deterministic synthetic 256^3 halo cubes instead of reading files.",
    )
    parser.add_argument(
        "--synthetic-dim",
        type=int,
        default=256,
        help="Spatial dimension of --synthetic cubes (default: 256).",
    )
    parser.add_argument(
        "--synthetic-channels",
        type=int,
        choices=(1, 4),
        default=1,
        help="Channels for --synthetic cubes: 1 (u8) or 4 (RGBA u8) (default: 1).",
    )
    parser.add_argument(
        "--output",
        "-o",
        help="Output path for the CGSPACK1 binary archive.",
    )
    parser.add_argument(
        "--target-dim",
        type=int,
        default=DEFAULT_TARGET_DIM,
        help=f"Target preview cube dimension (default: {DEFAULT_TARGET_DIM}).",
    )
    parser.add_argument(
        "--codec",
        choices=tuple(sorted(CODEC_NAME_TO_ID)),
        default="zlib",
        help="Compression codec for payloads: zlib or none (default: zlib).",
    )
    parser.add_argument(
        "--level",
        type=int,
        default=DEFAULT_COMPRESSION_LEVEL,
        help=f"Compression level 0..9 (default: {DEFAULT_COMPRESSION_LEVEL}).",
    )
    parser.add_argument(
        "--field",
        default="density",
        help="Default field name for --input files (default: density).",
    )
    parser.add_argument(
        "--lod-level",
        type=int,
        default=0,
        help="LOD level stored in TOC entries (default: 0).",
    )
    parser.add_argument(
        "--raw-shape",
        help="Explicit shape D,H,W or D,H,W,C for raw .bin/.raw inputs.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON report to stdout.",
    )
    parser.add_argument(
        "--json-report",
        help="Write machine-readable JSON report to the given file path.",
    )
    return parser


def _collect_inputs(args: argparse.Namespace) -> list[VolumeItem]:
    raw_shape = _parse_raw_shape(args.raw_shape)
    items: list[VolumeItem] = []

    if args.manifest:
        if "\x00" in args.manifest:
            raise ValueError("manifest path must not contain NUL bytes")
        manifest_path = Path(args.manifest)
        manifest_root = manifest_path.parent.resolve()
        entries = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(entries, list):
            raise ValueError("manifest JSON must be a list of object entries")
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("path"), str) or not entry["path"].strip():
                raise ValueError("each manifest entry must be an object with a non-empty string 'path'")
            entry_path_str = entry["path"]
            if "\x00" in entry_path_str:
                raise ValueError("manifest entry 'path' must not contain NUL bytes")
            p = Path(entry_path_str)
            if not p.is_absolute():
                resolved = (manifest_path.parent / p).resolve()
                try:
                    resolved.relative_to(manifest_root)
                except ValueError as exc:
                    raise ValueError(
                        f"manifest entry path escapes manifest directory: {entry_path_str!r}"
                    ) from exc
                p = resolved
            raw_obj_id = entry.get("object_id")
            if raw_obj_id is not None and not isinstance(raw_obj_id, str):
                raise ValueError("manifest entry 'object_id' must be a string")
            raw_field = entry.get("field")
            if raw_field is not None and not isinstance(raw_field, str):
                raise ValueError("manifest entry 'field' must be a string")
            raw_level = entry.get("level") if "level" in entry and entry["level"] is not None else args.lod_level
            if isinstance(raw_level, bool) or not isinstance(raw_level, int):
                raise ValueError(f"manifest entry 'level' must be an integer, got {raw_level!r}")
            items.extend(
                load_volume_file(
                    p,
                    object_id=raw_obj_id or p.stem,
                    level=raw_level,
                    field=raw_field if raw_field is not None else args.field,
                    raw_shape=raw_shape,
                )
            )

    for raw_in in args.input:
        p = Path(raw_in)
        if p.is_dir():
            for child in sorted(p.iterdir()):
                if child.is_file() and child.suffix.lower() in (".npy", ".npz", ".raw", ".bin", ".u8"):
                    items.extend(
                        load_volume_file(
                            child,
                            level=args.lod_level,
                            field=args.field,
                            raw_shape=raw_shape,
                        )
                    )
        else:
            items.extend(
                load_volume_file(
                    p,
                    level=args.lod_level,
                    field=args.field,
                    raw_shape=raw_shape,
                )
            )

    if args.synthetic > 0:
        for i in range(args.synthetic):
            cube = generate_synthetic_halo_cube(
                dim=args.synthetic_dim,
                channels=args.synthetic_channels,
                seed=1000 + i,
            )
            items.append(
                VolumeItem(
                    object_id=f"halo-{i:04d}",
                    cube=cube,
                    level=args.lod_level,
                    field="rgba" if args.synthetic_channels == 4 else args.field,
                )
            )

    return items


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.verify:
        if args.lookup_iters <= 0:
            parser.error("--lookup-iters must be >= 1")
        try:
            report = verify_pack(args.verify, lookup_iterations=args.lookup_iters)
        except (PackFormatError, OSError, ValueError) as exc:
            print(f"CGSPACK1 verify FAILED: {exc}", file=sys.stderr)
            return 2
        payload = report.to_dict()
        if args.json_report:
            try:
                _atomic_write_bytes(Path(args.json_report), [(json.dumps(payload, indent=2) + "\n").encode("utf-8")])
            except (OSError, ValueError) as exc:
                print(f"CGSPACK1 verify FAILED: {exc}", file=sys.stderr)
                return 2
        if args.json:
            print(json.dumps(payload, indent=2))
        else:
            print(format_verify_summary(report))
        return 0

    if not args.output:
        parser.error("--output is required when building a pack (or pass --verify PACK_PATH)")
    if args.synthetic < 0:
        parser.error("--synthetic must be >= 0")
    if args.synthetic_dim <= 0:
        parser.error("--synthetic-dim must be >= 1")
    if not (1 <= args.target_dim <= 0xFFFF):
        parser.error("--target-dim must be in [1, 65535]")
    if not (0 <= args.level <= 9):
        parser.error("--level must be in [0, 9]")
    if not (0 <= args.lod_level <= 0xFFFF):
        parser.error("--lod-level must be in [0, 65535]")

    try:
        items = _collect_inputs(args)
    except (PackFormatError, OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        print(f"CGSPACK1 build FAILED: {exc}", file=sys.stderr)
        return 2
    if not items:
        parser.error("no input volumes provided (use --input, --manifest, or --synthetic N)")

    try:
        report = build_pack(
            items,
            args.output,
            target_dim=args.target_dim,
            codec=args.codec,
            compression_level=args.level,
        )
        payload = report.to_dict()
        if args.json_report:
            _atomic_write_bytes(Path(args.json_report), [(json.dumps(payload, indent=2) + "\n").encode("utf-8")])
    except (PackFormatError, OSError, ValueError, TypeError) as exc:
        print(f"CGSPACK1 build FAILED: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(payload, indent=2))
    else:
        print(format_build_summary(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
