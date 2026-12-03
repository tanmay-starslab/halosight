#!/usr/bin/env python3
"""Build and verify deterministic CGSPACK1 offline 64^3 preview volume packs.

Pure-stdlib + NumPy CLI and library for:
- Downsampling 256^3 u8/RGBA volume cubes into ultra-compact 64^3 offline
  preview cubes via deterministic integer 2x2x2 block-averaging stages
  (256^3 -> 128^3 -> 64^3).
- Packing preview cubes into a deterministic ``CGSPACK1`` binary archive with:
  * 64-byte CRC32-protected header
  * Sorted fixed-stride TOC + UTF-8 key pool supporting O(log N) microsecond
    binary-search lookup directly over ``mmap``/``memoryview``
  * Deterministic ``zlib`` or ``gzip`` (``mtime=0``) compressed payloads
  * Per-entry compressed and uncompressed CRC32 integrity checks
- Reporting exact compression ratios and per-object byte sizes.
- Validating pack integrity and benchmarking TOC lookup latency via ``--verify``.
"""

from __future__ import annotations

import argparse
import dataclasses
import gzip
import json
import mmap
import os
import struct
import sys
import time
import zlib
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np

# ---------------------------------------------------------------------------
# CGSPACK1 binary format constants
# ---------------------------------------------------------------------------

MAGIC = b"CGSPACK1"
FORMAT_VERSION = 1

CODEC_NONE = 0
CODEC_ZLIB = 1
CODEC_GZIP = 2

CODEC_NAME_TO_ID = {
    "none": CODEC_NONE,
    "zlib": CODEC_ZLIB,
    "gzip": CODEC_GZIP,
}
CODEC_ID_TO_NAME = {v: k for k, v in CODEC_NAME_TO_ID.items()}

# Header layout (64 bytes, little-endian):
#   magic[8], version(u32), flags(u32), entry_count(u32), default_codec(u32),
#   toc_offset(u64), toc_byte_len(u64), data_offset(u64), total_file_size(u64),
#   toc_crc32(u32), header_crc32(u32)
HEADER_STRUCT = struct.Struct("<8sIIIIQQQQII")
HEADER_SIZE = HEADER_STRUCT.size  # 64 bytes

# Fixed-stride TOC entry layout (56 bytes, little-endian):
#   key_offset(u64), key_len(u32),
#   payload_offset(u64), compressed_len(u64), raw_len(u64),
#   raw_crc32(u32), compressed_crc32(u32),
#   codec(u8), channels(u8),
#   dim_x(u16), dim_y(u16), dim_z(u16), level(u16), reserved(u16)
TOC_ENTRY_STRUCT = struct.Struct("<QIQQQIIBBHHHHH")
TOC_ENTRY_SIZE = TOC_ENTRY_STRUCT.size  # 56 bytes
_KEY_REF_STRUCT = struct.Struct("<QI")

MAX_ENTRIES = 1_000_000
MAX_KEY_BYTES = 1024
MAX_ENTRY_RAW_BYTES = 256 * 256 * 256 * 4  # 64 MiB upper safety bound per entry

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
    default_codec: int
    toc_offset: int
    toc_byte_len: int
    data_offset: int
    total_file_size: int
    toc_crc32: int
    header_crc32: int


@dataclasses.dataclass(frozen=True)
class TocEntry:
    key: str
    payload_offset: int
    compressed_len: int
    raw_len: int
    raw_crc32: int
    compressed_crc32: int
    codec: int
    channels: int
    dims: tuple[int, int, int]
    level: int

    @property
    def codec_name(self) -> str:
        return CODEC_ID_TO_NAME.get(self.codec, f"unknown({self.codec})")

    @property
    def shape(self) -> tuple[int, ...]:
        if self.channels == 1:
            return self.dims
        return (*self.dims, self.channels)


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
    raw_crc32: int
    compressed_crc32: int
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
            "raw_crc32": f"0x{self.raw_crc32:08x}",
            "compressed_crc32": f"0x{self.compressed_crc32:08x}",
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


def canonical_key(object_id: str, level: int = 0, field: str = "density") -> str:
    """Return canonical sorted TOC key ``{object_id}/L{level}/{field}``."""
    obj = object_id.strip()
    fld = field.strip()
    if not obj or not fld:
        raise ValueError("object_id and field must be non-empty strings")
    if "\x00" in obj or "\x00" in fld:
        raise ValueError("object_id and field must not contain NUL bytes")
    if level < 0 or level > 0xFFFF:
        raise ValueError(f"level must be in [0, 65535], got {level}")
    key = f"{obj}/L{level}/{fld}"
    if len(key.encode("utf-8")) > MAX_KEY_BYTES:
        raise ValueError(f"canonical key exceeds {MAX_KEY_BYTES} UTF-8 bytes")
    return key


def _validate_cube(cube: np.ndarray) -> tuple[np.ndarray, int]:
    """Validate and return C-contiguous uint8 volume array and channel count."""
    arr = np.asarray(cube)
    if arr.dtype != np.uint8:
        raise ValueError(f"expected uint8 volume cube, got dtype={arr.dtype}")
    if arr.ndim == 3:
        channels = 1
    elif arr.ndim == 4:
        channels = int(arr.shape[3])
        if channels not in (1, 2, 3, 4):
            raise ValueError(f"expected 1..4 channels for 4D cube, got {channels}")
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
    if target_dim <= 0 or target_dim > 0xFFFF:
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
    if codec == CODEC_NONE:
        return raw_bytes
    if codec == CODEC_ZLIB:
        return zlib.compress(raw_bytes, level=level)
    if codec == CODEC_GZIP:
        # mtime=0 ensures byte-for-byte deterministic output across runs.
        return gzip.compress(raw_bytes, compresslevel=level, mtime=0)
    raise ValueError(f"unsupported codec id: {codec}")


def decompress_payload(compressed_bytes: bytes, codec: int, expected_raw_len: int) -> bytes:
    """Decompress payload with bounded output length protection against zip bombs."""
    if expected_raw_len < 0 or expected_raw_len > MAX_ENTRY_RAW_BYTES:
        raise PackFormatError(
            f"entry raw_len {expected_raw_len} exceeds safety limit {MAX_ENTRY_RAW_BYTES}"
        )
    if codec == CODEC_NONE:
        raw = compressed_bytes
    elif codec == CODEC_ZLIB:
        decompressor = zlib.decompressobj()
        raw = decompressor.decompress(compressed_bytes, expected_raw_len + 1)
        if not decompressor.eof or decompressor.unconsumed_tail:
            raise PackFormatError(
                f"zlib payload expanded beyond declared raw_len={expected_raw_len}"
            )
        raw += decompressor.flush()
    elif codec == CODEC_GZIP:
        decompressor = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        raw = decompressor.decompress(compressed_bytes, expected_raw_len + 1)
        if not decompressor.eof or decompressor.unconsumed_tail:
            raise PackFormatError(
                f"gzip payload expanded beyond declared raw_len={expected_raw_len}"
            )
        raw += decompressor.flush()
    else:
        raise PackFormatError(f"unsupported codec id: {codec}")

    if len(raw) != expected_raw_len:
        raise PackFormatError(
            f"decompressed size mismatch: expected {expected_raw_len}, got {len(raw)}"
        )
    return raw


def _crc32(data: bytes | memoryview) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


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
    if not (0 <= compression_level <= 9):
        raise ValueError(f"compression_level must be in [0, 9], got {compression_level}")
    if len(items) > MAX_ENTRIES:
        raise ValueError(f"entry count {len(items)} exceeds MAX_ENTRIES={MAX_ENTRIES}")

    codec_id = CODEC_NAME_TO_ID[codec]

    # Sort deterministically by UTF-8 canonical key bytes and reject duplicates.
    keyed: list[tuple[bytes, str, VolumeItem]] = []
    seen_keys: set[bytes] = set()
    for item in items:
        key_str = item.canonical_key
        key_bytes = key_str.encode("utf-8")
        if key_bytes in seen_keys:
            raise ValueError(f"duplicate canonical key in pack: {key_str!r}")
        seen_keys.add(key_bytes)
        keyed.append((key_bytes, key_str, item))
    keyed.sort(key=lambda pair: pair[0])

    prepared: list[dict[str, object]] = []
    key_pool_chunks: list[bytes] = []
    key_cursor = 0

    for key_bytes, key_str, item in keyed:
        src_arr, _ = _validate_cube(item.cube)
        preview = downsample_volume(src_arr, target_dim=target_dim)
        _, channels = _validate_cube(preview)
        raw_bytes = preview.tobytes(order="C")
        raw_len = len(raw_bytes)
        if raw_len > MAX_ENTRY_RAW_BYTES:
            raise ValueError(f"preview entry {key_str!r} raw size {raw_len} exceeds safety limit")
        raw_crc = _crc32(raw_bytes)
        compressed = compress_payload(raw_bytes, codec_id, level=compression_level)
        comp_crc = _crc32(compressed)

        prepared.append(
            {
                "key_str": key_str,
                "key_offset": key_cursor,
                "key_len": len(key_bytes),
                "item": item,
                "source_shape": src_arr.shape,
                "preview_shape": preview.shape,
                "source_raw_bytes": int(src_arr.nbytes),
                "raw_len": raw_len,
                "raw_crc32": raw_crc,
                "compressed": compressed,
                "compressed_len": len(compressed),
                "compressed_crc32": comp_crc,
                "channels": channels,
                "dims": (int(preview.shape[0]), int(preview.shape[1]), int(preview.shape[2])),
            }
        )
        key_pool_chunks.append(key_bytes)
        key_cursor += len(key_bytes)

    entry_count = len(prepared)
    key_pool = b"".join(key_pool_chunks)
    toc_offset = HEADER_SIZE
    toc_byte_len = entry_count * TOC_ENTRY_SIZE + len(key_pool)
    # 8-byte align payload section for clean mmap reads.
    pad_len = (8 - ((toc_offset + toc_byte_len) % 8)) % 8
    data_offset = toc_offset + toc_byte_len + pad_len

    toc_records = bytearray()
    payload_cursor = data_offset
    object_reports: list[ObjectBuildReport] = []

    for rec in prepared:
        item = rec["item"]
        assert isinstance(item, VolumeItem)
        dims = rec["dims"]
        assert isinstance(dims, tuple)
        comp_len = int(rec["compressed_len"])
        raw_len = int(rec["raw_len"])
        src_bytes = int(rec["source_raw_bytes"])

        toc_records.extend(
            TOC_ENTRY_STRUCT.pack(
                int(rec["key_offset"]),
                int(rec["key_len"]),
                payload_cursor,
                comp_len,
                raw_len,
                int(rec["raw_crc32"]),
                int(rec["compressed_crc32"]),
                codec_id,
                int(rec["channels"]),
                dims[0],
                dims[1],
                dims[2],
                item.level,
                0,
            )
        )
        payload_cursor += comp_len

        object_reports.append(
            ObjectBuildReport(
                key=str(rec["key_str"]),
                object_id=item.object_id,
                level=item.level,
                field=item.field,
                source_shape=rec["source_shape"],  # type: ignore[arg-type]
                preview_shape=rec["preview_shape"],  # type: ignore[arg-type]
                source_raw_bytes=src_bytes,
                preview_raw_bytes=raw_len,
                compressed_bytes=comp_len,
                codec=codec,
                raw_crc32=int(rec["raw_crc32"]),
                compressed_crc32=int(rec["compressed_crc32"]),
                downsample_ratio=(src_bytes / raw_len) if raw_len else 0.0,
                codec_compression_ratio=(raw_len / comp_len) if comp_len else 0.0,
                overall_compression_ratio=(src_bytes / comp_len) if comp_len else 0.0,
            )
        )

    toc_bytes = bytes(toc_records) + key_pool
    assert len(toc_bytes) == toc_byte_len
    toc_crc32 = _crc32(toc_bytes)
    total_file_size = payload_cursor

    header_prefix = struct.pack(
        "<8sIIIIQQQQI",
        MAGIC,
        FORMAT_VERSION,
        0,  # flags
        entry_count,
        codec_id,
        toc_offset,
        toc_byte_len,
        data_offset,
        total_file_size,
        toc_crc32,
    )
    header_crc32 = _crc32(header_prefix)
    header_bytes = header_prefix + struct.pack("<I", header_crc32)
    assert len(header_bytes) == HEADER_SIZE

    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    with tmp_path.open("wb") as fh:
        fh.write(header_bytes)
        fh.write(toc_bytes)
        if pad_len:
            fh.write(b"\x00" * pad_len)
        for rec in prepared:
            fh.write(rec["compressed"])  # type: ignore[arg-type]
    os.replace(tmp_path, out_path)

    total_src = sum(o.source_raw_bytes for o in object_reports)
    total_prev = sum(o.preview_raw_bytes for o in object_reports)
    total_comp = sum(o.compressed_bytes for o in object_reports)

    return PackBuildReport(
        output_path=str(out_path),
        codec=codec,
        compression_level=compression_level,
        target_dim=target_dim,
        entry_count=entry_count,
        header_bytes=HEADER_SIZE,
        toc_bytes=toc_byte_len,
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
# Reader & Verifier (O(log N) binary-search TOC lookup over mmap)
# ---------------------------------------------------------------------------


class PackReader:
    """Zero-copy mmap reader for CGSPACK1 archives with O(log N) binary-search TOC."""

    def __init__(self, path: str | os.PathLike[str]) -> None:
        self.path = Path(path)
        self._fh = self.path.open("rb")
        self._file_size = os.fstat(self._fh.fileno()).st_size
        if self._file_size < HEADER_SIZE:
            self._fh.close()
            raise PackFormatError(
                f"file too small ({self._file_size} bytes) to contain CGSPACK1 header"
            )
        self._mm = mmap.mmap(self._fh.fileno(), 0, access=mmap.ACCESS_READ)
        self._buf = memoryview(self._mm)
        try:
            self.header = self._parse_and_validate_header()
            self._toc_offset = self.header.toc_offset
            self._entry_count = self.header.entry_count
            self._key_pool_start = self._toc_offset + self._entry_count * TOC_ENTRY_SIZE
            self._key_pool_end = self._toc_offset + self.header.toc_byte_len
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
            default_codec,
            toc_offset,
            toc_byte_len,
            data_offset,
            total_file_size,
            toc_crc32,
            header_crc32,
        ) = HEADER_STRUCT.unpack_from(self._buf, 0)

        if magic != MAGIC:
            raise PackFormatError(f"invalid magic: expected {MAGIC!r}, got {magic!r}")
        if version != FORMAT_VERSION:
            raise PackFormatError(f"unsupported CGSPACK1 version: {version}")
        computed_header_crc = _crc32(self._buf[: HEADER_SIZE - 4])
        if computed_header_crc != header_crc32:
            raise PackFormatError(
                f"header CRC32 mismatch: expected 0x{header_crc32:08x}, "
                f"computed 0x{computed_header_crc:08x}"
            )
        if total_file_size != self._file_size:
            raise PackFormatError(
                f"file size mismatch (truncated or trailing bytes): "
                f"header declares {total_file_size}, actual {self._file_size}"
            )
        if entry_count > MAX_ENTRIES:
            raise PackFormatError(f"entry_count {entry_count} exceeds MAX_ENTRIES={MAX_ENTRIES}")
        if toc_offset != HEADER_SIZE:
            raise PackFormatError(f"unexpected toc_offset {toc_offset}; expected {HEADER_SIZE}")
        if toc_offset + toc_byte_len > data_offset or data_offset > total_file_size:
            raise PackFormatError(
                f"invalid section bounds: toc=({toc_offset}, +{toc_byte_len}), "
                f"data_offset={data_offset}, total={total_file_size}"
            )
        if entry_count * TOC_ENTRY_SIZE > toc_byte_len:
            raise PackFormatError(
                f"toc_byte_len {toc_byte_len} smaller than {entry_count} fixed TOC entries"
            )
        computed_toc_crc = _crc32(self._buf[toc_offset : toc_offset + toc_byte_len])
        if computed_toc_crc != toc_crc32:
            raise PackFormatError(
                f"TOC CRC32 mismatch: expected 0x{toc_crc32:08x}, computed 0x{computed_toc_crc:08x}"
            )
        return PackHeader(
            version=version,
            flags=flags,
            entry_count=entry_count,
            default_codec=default_codec,
            toc_offset=toc_offset,
            toc_byte_len=toc_byte_len,
            data_offset=data_offset,
            total_file_size=total_file_size,
            toc_crc32=toc_crc32,
            header_crc32=header_crc32,
        )

    def _entry_at(self, index: int) -> TocEntry:
        pos = self._toc_offset + index * TOC_ENTRY_SIZE
        (
            key_off,
            key_len,
            payload_off,
            comp_len,
            raw_len,
            raw_crc,
            comp_crc,
            codec,
            channels,
            dx,
            dy,
            dz,
            level,
            _reserved,
        ) = TOC_ENTRY_STRUCT.unpack_from(self._buf, pos)
        k_start = self._key_pool_start + key_off
        k_end = k_start + key_len
        if key_len == 0 or key_len > MAX_KEY_BYTES or k_end > self._key_pool_end:
            raise PackFormatError(f"TOC entry {index} has out-of-bounds key slice")
        key_str = bytes(self._buf[k_start:k_end]).decode("utf-8")
        return TocEntry(
            key=key_str,
            payload_offset=payload_off,
            compressed_len=comp_len,
            raw_len=raw_len,
            raw_crc32=raw_crc,
            compressed_crc32=comp_crc,
            codec=codec,
            channels=channels,
            dims=(dx, dy, dz),
            level=level,
        )

    def lookup(self, key: str | bytes) -> TocEntry | None:
        """O(log N) binary-search lookup directly over the mmap TOC."""
        target = key.encode("utf-8") if isinstance(key, str) else key
        lo = 0
        hi = self._entry_count - 1
        toc_offset = self._toc_offset
        key_pool_start = self._key_pool_start
        key_pool_end = self._key_pool_end
        buf = self._buf
        unpack_key_ref = _KEY_REF_STRUCT.unpack_from

        while lo <= hi:
            mid = (lo + hi) >> 1
            pos = toc_offset + mid * TOC_ENTRY_SIZE
            k_off, k_len = unpack_key_ref(buf, pos)
            k_start = key_pool_start + k_off
            k_end = k_start + k_len
            if k_end > key_pool_end:
                raise PackFormatError(f"corrupt key bounds at TOC index {mid}")
            candidate = bytes(buf[k_start:k_end])
            if candidate == target:
                return self._entry_at(mid)
            if candidate < target:
                lo = mid + 1
            else:
                hi = mid - 1
        return None

    def iter_entries(self) -> Iterable[TocEntry]:
        for idx in range(self._entry_count):
            yield self._entry_at(idx)

    def read_cube(self, key: str) -> np.ndarray:
        """Look up ``key``, verify both CRCs, decompress, and return uint8 ndarray."""
        entry = self.lookup(key)
        if entry is None:
            raise KeyError(f"key not found in CGSPACK1 archive: {key!r}")
        return self.read_entry_cube(entry)

    def read_entry_cube(self, entry: TocEntry) -> np.ndarray:
        end = entry.payload_offset + entry.compressed_len
        if entry.payload_offset < self.header.data_offset or end > self.header.total_file_size:
            raise PackFormatError(
                f"entry {entry.key!r} payload range [{entry.payload_offset}, {end}) out of bounds"
            )
        comp_bytes = bytes(self._buf[entry.payload_offset : end])
        comp_crc = _crc32(comp_bytes)
        if comp_crc != entry.compressed_crc32:
            raise PackFormatError(
                f"compressed CRC32 mismatch for {entry.key!r}: "
                f"expected 0x{entry.compressed_crc32:08x}, got 0x{comp_crc:08x}"
            )
        expected_voxels = entry.dims[0] * entry.dims[1] * entry.dims[2] * entry.channels
        if entry.raw_len != expected_voxels:
            raise PackFormatError(
                f"entry {entry.key!r} raw_len {entry.raw_len} != dims*channels {expected_voxels}"
            )
        raw_bytes = decompress_payload(comp_bytes, entry.codec, entry.raw_len)
        raw_crc = _crc32(raw_bytes)
        if raw_crc != entry.raw_crc32:
            raise PackFormatError(
                f"raw CRC32 mismatch for {entry.key!r}: "
                f"expected 0x{entry.raw_crc32:08x}, got 0x{raw_crc:08x}"
            )
        return np.frombuffer(raw_bytes, dtype=np.uint8).reshape(entry.shape).copy()


def verify_pack(
    path: str | os.PathLike[str],
    *,
    lookup_iterations: int = 200,
) -> PackVerifyReport:
    """Validate header, sorted TOC, non-overlapping ranges, all CRCs, and TOC lookup speed."""
    with PackReader(path) as reader:
        entries = list(reader.iter_entries())

        # Verify strict key ordering.
        prev_key_bytes: bytes | None = None
        ranges: list[tuple[int, int, str]] = []
        total_raw = 0
        total_comp = 0
        obj_summaries: list[dict[str, object]] = []

        for entry in entries:
            kb = entry.key.encode("utf-8")
            if prev_key_bytes is not None and kb <= prev_key_bytes:
                raise PackFormatError(
                    f"TOC is not strictly sorted: {entry.key!r} follows {prev_key_bytes!r}"
                )
            prev_key_bytes = kb

            if entry.channels not in (1, 2, 3, 4):
                raise PackFormatError(
                    f"entry {entry.key!r} has unsupported channel count {entry.channels}"
                )
            if any(d == 0 for d in entry.dims):
                raise PackFormatError(f"entry {entry.key!r} has zero dimension {entry.dims}")

            start = entry.payload_offset
            end = start + entry.compressed_len
            if start < reader.header.data_offset or end > reader.header.total_file_size:
                raise PackFormatError(
                    f"entry {entry.key!r} payload [{start}, {end}) outside data section"
                )
            ranges.append((start, end, entry.key))

            # Full payload decompression + CRC verification.
            _ = reader.read_entry_cube(entry)

            total_raw += entry.raw_len
            total_comp += entry.compressed_len
            obj_summaries.append(
                {
                    "key": entry.key,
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

        # Verify non-overlapping payload ranges.
        ranges.sort(key=lambda r: r[0])
        for idx in range(1, len(ranges)):
            prev_start, prev_end, prev_k = ranges[idx - 1]
            cur_start, _cur_end, cur_k = ranges[idx]
            if cur_start < prev_end:
                raise PackFormatError(
                    f"overlapping payload ranges: {prev_k!r} [{prev_start}, {prev_end}) "
                    f"and {cur_k!r} starting at {cur_start}"
                )

        # Microsecond TOC lookup benchmark.
        timings_us: list[float] = []
        iters = max(1, lookup_iterations) if entries else 0
        if entries:
            keys_bytes = [e.key.encode("utf-8") for e in entries]
            n_keys = len(keys_bytes)
            for i in range(iters):
                k = keys_bytes[i % n_keys]
                t0 = time.perf_counter_ns()
                found = reader.lookup(k)
                t1 = time.perf_counter_ns()
                if found is None:
                    raise PackFormatError(f"binary-search lookup failed for existing key {k!r}")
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
            pack_total_bytes=reader.header.total_file_size,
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
    p = Path(path)
    obj_name = object_id or p.stem
    suffix = p.suffix.lower()

    if suffix == ".npy":
        arr = np.load(p, allow_pickle=False)
        return [VolumeItem(object_id=obj_name, cube=arr, level=level, field=field)]
    if suffix == ".npz":
        items: list[VolumeItem] = []
        with np.load(p, allow_pickle=False) as zf:
            for key in sorted(zf.files):
                items.append(VolumeItem(object_id=obj_name, cube=zf[key], level=level, field=key))
        return items
    if suffix in (".raw", ".bin", ".u8"):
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
    if channels != 4:
        raise ValueError(f"synthetic generator supports channels=1 or 4, got {channels}")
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
    parts = [int(x.strip()) for x in spec.split(",") if x.strip()]
    if len(parts) not in (3, 4) or any(p <= 0 for p in parts):
        raise ValueError(f"invalid --raw-shape {spec!r}; expected D,H,W or D,H,W,C")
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
        help="Compression codec for payloads (default: zlib).",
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
        manifest_path = Path(args.manifest)
        entries = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(entries, list):
            raise ValueError("manifest JSON must be a list of object entries")
        for entry in entries:
            p = Path(entry["path"])
            if not p.is_absolute():
                p = manifest_path.parent / p
            items.extend(
                load_volume_file(
                    p,
                    object_id=str(entry.get("object_id") or p.stem),
                    level=int(entry.get("level", args.lod_level)),
                    field=str(entry.get("field", args.field)),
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
        try:
            report = verify_pack(args.verify, lookup_iterations=args.lookup_iters)
        except (PackFormatError, OSError, ValueError) as exc:
            print(f"CGSPACK1 verify FAILED: {exc}", file=sys.stderr)
            return 2
        payload = report.to_dict()
        if args.json_report:
            Path(args.json_report).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        if args.json:
            print(json.dumps(payload, indent=2))
        else:
            print(format_verify_summary(report))
        return 0

    if not args.output:
        parser.error("--output is required when building a pack (or pass --verify PACK_PATH)")

    items = _collect_inputs(args)
    if not items:
        parser.error("no input volumes provided (use --input, --manifest, or --synthetic N)")

    report = build_pack(
        items,
        args.output,
        target_dim=args.target_dim,
        codec=args.codec,
        compression_level=args.level,
    )
    payload = report.to_dict()
    if args.json_report:
        Path(args.json_report).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    if args.json:
        print(json.dumps(payload, indent=2))
    else:
        print(format_build_summary(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
