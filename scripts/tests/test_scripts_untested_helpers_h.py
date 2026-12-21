"""Offline edge-case tests for build_astro_splat_pack, build_salsa_compare_fixture, and salsa_live_index."""

from __future__ import annotations

import gzip
import importlib.util
import io
import json
import math
import os
import stat
import subprocess
import sys
import urllib.error
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str, suffix: str = "r8_t9w8_h") -> Any:
    mod_name = f"{name}_{suffix}"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _no_tmp_files(directory: Path) -> list[str]:
    if not directory.exists():
        return []
    return sorted(p.name for p in directory.iterdir() if p.name.endswith(".tmp"))


def _write_two_chunk_snapshot(
    snapdir: Path,
    counts: tuple[int, ...] = (2, 3),
    *,
    header_total: int | None = None,
    nfiles: int = 2,
    box_size: float = 100.0,
    hubble_param: float = 0.6774,
    include_full_fields: bool = False,
) -> None:
    h5py = pytest.importorskip("h5py")
    snapdir.mkdir(parents=True, exist_ok=True)
    total = sum(counts) if header_total is None else header_total
    offset = 0
    for idx, c in enumerate(counts):
        p = snapdir / f"snap_091.{idx}.hdf5"
        with h5py.File(p, "w") as f:
            h = f.create_group("Header")
            h.attrs["NumFilesPerSnapshot"] = nfiles
            h.attrs["NumPart_ThisFile"] = np.array([c, 0, 0, 0, 0, 0], dtype=np.int64)
            h.attrs["NumPart_Total"] = np.array([total, 0, 0, 0, 0, 0], dtype=np.uint32)
            h.attrs["NumPart_Total_HighWord"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.uint32)
            h.attrs["BoxSize"] = box_size
            h.attrs["Redshift"] = 0.1
            h.attrs["Time"] = 1.0 / 1.1
            h.attrs["HubbleParam"] = hubble_param
            h.attrs["Omega0"] = 0.3089
            h.attrs["OmegaLambda"] = 0.6911
            pt0 = f.create_group("PartType0")
            vals = np.arange(offset, offset + c, dtype=np.float64)
            pt0.create_dataset("Density", data=np.full(c, 1.0e-3) if include_full_fields else vals + 1.0)
            if include_full_fields:
                z_coords = np.linspace(25.0, 75.0, c) if c > 0 else np.empty(0)
                pt0.create_dataset(
                    "Coordinates",
                    data=np.column_stack([np.full(c, 10.0), np.full(c, 10.0), z_coords]),
                )
                pt0.create_dataset("InternalEnergy", data=np.full(c, 500.0))
                pt0.create_dataset("ElectronAbundance", data=np.full(c, 1.15))
                pt0.create_dataset("GFM_Metallicity", data=np.full(c, 0.01))
                pt0.create_dataset("Velocities", data=np.zeros((c, 3)))
                pt0.create_dataset("StarFormationRate", data=np.zeros(c))
                pt0.create_dataset("Masses", data=np.full(c, 1.0))
                pt0.create_dataset("GFM_Metals", data=np.full((c, 10), 0.01))
            else:
                pt0.create_dataset("Coordinates", data=np.column_stack([vals, vals + 10.0, vals + 20.0]))
        offset += c


def _make_h5_bytes(writer_fn: Any) -> bytes:
    h5py = pytest.importorskip("h5py")
    buf = io.BytesIO()
    with h5py.File(buf, "w") as f:
        writer_fn(f)
    return buf.getvalue()


def _make_ray_bytes(
    cell_inds: np.ndarray,
    dl: np.ndarray,
    ray_pos: np.ndarray,
    total_dl: float = 100.0,
) -> bytes:
    def _w(f: Any) -> None:
        f.create_dataset("cell_inds", data=cell_inds)
        f.create_dataset("rays_dl", data=dl)
        f.create_dataset("ray_pos", data=ray_pos)
        f.attrs["total_dl"] = total_dl

    return _make_h5_bytes(_w)


def _make_spec_bytes(
    line: str,
    *,
    ew: float = 0.2,
    n_cm2: float = 1.0e14,
    redshift: float = 0.1,
    bad: str = "",
) -> bytes:
    def _w(f: Any) -> None:
        wave = np.array([1030.0]) if bad == "short_wave" else np.linspace(1030.0, 1032.0, 10)
        tau = np.zeros(wave.size, dtype=np.float64)
        if tau.size > 5:
            tau[5] = 0.5
        if bad == "nan_tau":
            tau[2] = float("nan")
        if bad == "short_tau":
            tau = np.zeros(wave.size - 1)
        f.create_dataset("wave", data=wave)
        f.create_dataset(f"tau_{line}", data=tau)
        f.create_dataset(f"EW_{line}", data=float("nan") if bad == "nan_ew" else ew)
        f.create_dataset(f"N_{line}", data=n_cm2)
        f.attrs["redshift"] = redshift

    return _make_h5_bytes(_w)


# ---------------------------------------------------------------------------
# 1. scripts/build_astro_splat_pack.py
# ---------------------------------------------------------------------------


def test_bsp_quaternion_and_covariance_edge_cases() -> None:
    bsp = _load("build_astro_splat_pack")

    # Wrong-length inputs raise SplatFormatError instead of IndexError or silent truncation.
    for bad_q in ((), (0.0, 0.0, 1.0), (0.0, 0.0, 0.0, 1.0, 0.0)):
        with pytest.raises(bsp.SplatFormatError):
            bsp.normalize_quat(bad_q)
    for bad_v in ((), (1.0, 0.0), (1.0, 0.0, 0.0, 0.0)):
        with pytest.raises(bsp.SplatFormatError):
            bsp.quat_from_axis_angle(bad_v, 0.5)
        with pytest.raises(bsp.SplatFormatError):
            bsp.quat_align_x_to_dir(bad_v)

    # Zero, NaN, Inf, and huge overflow quaternions safely return identity.
    for deg_q in (
        (0.0, 0.0, 0.0, 0.0),
        (float("nan"), 0.0, 0.0, 1.0),
        (float("inf"), 0.0, 0.0, 1.0),
        (1.0e200, 1.0e200, 0.0, 0.0),
    ):
        assert bsp.normalize_quat(deg_q) == (0.0, 0.0, 0.0, 1.0)

    assert bsp.quat_from_axis_angle((0.0, 0.0, 0.0), 1.0) == (0.0, 0.0, 0.0, 1.0)
    assert bsp.quat_from_axis_angle((1.0, 0.0, 0.0), float("nan")) == (0.0, 0.0, 0.0, 1.0)
    assert bsp.quat_align_x_to_dir((0.0, 0.0, 0.0)) == (0.0, 0.0, 0.0, 1.0)
    assert bsp.quat_align_x_to_dir((float("nan"), 1.0, 0.0)) == (0.0, 0.0, 0.0, 1.0)
    assert bsp.quat_align_x_to_dir((1.0, 0.0, 0.0)) == (0.0, 0.0, 0.0, 1.0)
    assert bsp.quat_align_x_to_dir((-1.0, 0.0, 0.0)) == (0.0, 1.0, 0.0, 0.0)

    # rotation_matrix_to_quat rejects wrong shape and non-finite entries.
    with pytest.raises(bsp.SplatFormatError):
        bsp.rotation_matrix_to_quat(np.eye(2))
    bad_rot = np.eye(3)
    bad_rot[0, 0] = float("nan")
    with pytest.raises(bsp.SplatFormatError):
        bsp.rotation_matrix_to_quat(bad_rot)
    bad_rot[0, 0] = float("inf")
    with pytest.raises(bsp.SplatFormatError):
        bsp.rotation_matrix_to_quat(bad_rot)

    # Reflection matrix (det = -1) still converts to a unit quaternion.
    refl = np.diag([1.0, 1.0, -1.0])
    qr = bsp.rotation_matrix_to_quat(refl)
    assert math.isclose(sum(v * v for v in qr), 1.0, rel_tol=1e-12)

    # Batch quaternion conversion: empty, bad shapes, and degenerate rows -> identity without errors.
    assert bsp.quats_to_rotation_matrices_batch(np.empty((0, 4))).shape == (0, 3, 3)
    for bad_batch in (np.zeros((4,)), np.zeros((2, 3)), np.zeros((2, 2, 4)), "invalid"):
        with pytest.raises(bsp.SplatFormatError):
            bsp.quats_to_rotation_matrices_batch(bad_batch)  # type: ignore[arg-type]
    mats = bsp.quats_to_rotation_matrices_batch(
        np.array(
            [
                [0.0, 0.0, 0.0, 0.0],
                [float("nan"), 0.0, 0.0, 1.0],
                [float("inf"), 0.0, 0.0, 0.0],
                [1.0e200, 1.0e200, 0.0, 0.0],
                [0.0, 0.0, 0.0, 2.0],
            ]
        )
    )
    assert mats.shape == (5, 3, 3)
    for i in range(5):
        np.testing.assert_allclose(mats[i], np.eye(3), atol=1e-12)

    # Covariance decomposition rejects bad shapes, NaN/Inf, overflowed symmetrization, and bad min_scale_kpc.
    for bad_min in (True, False, -1.0, float("nan"), float("inf")):
        with pytest.raises(bsp.SplatFormatError):
            bsp.covariance_to_scale_and_quat(np.eye(3), min_scale_kpc=bad_min)  # type: ignore[arg-type]
    for bad_cov in (np.eye(2), np.full((3, 3), float("nan")), np.full((3, 3), 1.0e308)):
        with pytest.raises(bsp.SplatFormatError):
            bsp.covariance_to_scale_and_quat(bad_cov)
    with pytest.raises(bsp.SplatFormatError):
        bsp.covariance_to_scale_and_quat(np.eye(3), min_scale_kpc=1.0e200)
    scales, quat = bsp.covariance_to_scale_and_quat(-np.eye(3), min_scale_kpc=0.0)
    assert scales == (bsp.MIN_SCALE_KPC, bsp.MIN_SCALE_KPC, bsp.MIN_SCALE_KPC)
    assert math.isclose(sum(v * v for v in quat), 1.0, rel_tol=1e-12)


def test_bsp_splat_and_builder_validation() -> None:
    bsp = _load("build_astro_splat_pack")

    # isotropic() rejects wrong position length and bool/invalid phase.
    with pytest.raises(bsp.SplatFormatError):
        bsp.AstroGaussianSplat.isotropic((0.0, 1.0), 1.0, 1.0, 1.0, 0.1)
    with pytest.raises(bsp.SplatFormatError):
        bsp.AstroGaussianSplat.isotropic((0.0, 1.0, 2.0), 1.0, 1.0, 1.0, 0.1, phase=True)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.AstroGaussianSplat.isotropic((0.0, 1.0, 2.0), 1.0, 1.0, 1.0, 0.1, phase=99)  # type: ignore[arg-type]

    # validate() rejects bool phase, zero/tiny quat norm, negative metadata, and non-numeric strings.
    bad_phase = bsp.AstroGaussianSplat(
        position_kpc=(0.0, 0.0, 0.0),
        scale_kpc=(1.0, 1.0, 1.0),
        quat=(0.0, 0.0, 0.0, 1.0),
        weight=1.0,
        temperature_k=10.0,
        metallicity_zsun=0.1,
        phase=True,  # type: ignore[arg-type]
    )
    with pytest.raises(bsp.SplatFormatError):
        bad_phase.validate()
    with pytest.raises(bsp.SplatFormatError):
        bsp.sort_splats_by_importance([bad_phase])

    tiny_q = bsp.AstroGaussianSplat(
        position_kpc=(0.0, 0.0, 0.0),
        scale_kpc=(1.0, 1.0, 1.0),
        quat=(1.0e-12, 0.0, 0.0, 0.0),
        weight=1.0,
        temperature_k=10.0,
        metallicity_zsun=0.1,
    )
    with pytest.raises(bsp.SplatFormatError):
        tiny_q.validate()

    bad_str = bsp.AstroGaussianSplat(
        position_kpc=("oops", 0.0, 0.0),  # type: ignore[arg-type]
        scale_kpc=(1.0, 1.0, 1.0),
        quat=(0.0, 0.0, 0.0, 1.0),
        weight=1.0,
        temperature_k=10.0,
        metallicity_zsun=0.1,
    )
    with pytest.raises(bsp.SplatFormatError):
        bad_str.validate()

    # Empty particles still validates scalar parameters and array shapes.
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(np.empty((0, 3)), [], [], [], [], min_scale_kpc=-1.0)
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(np.empty((0, 3)), [1.0, 2.0], [], [], [])
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(np.empty((0, 3)), [], [], [], [], phases=True)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(np.empty((0, 3)), [], [], [], [], phases=99)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(np.empty((0, 3)), [], [], [], [], hsml_to_sigma=True)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(
            np.array([[0.0, 0.0, 0.0]]), 1.0, 1.0, 10.0, 0.1, covariances_kpc2=np.zeros((1, 2, 2))
        )
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(
            np.array([[0.0, 0.0, 0.0]]), 1.0, 1.0, 10.0, 0.1, velocities_kms=np.zeros((1, 2))
        )
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_particles(
            np.array([[0.0, 0.0, 0.0]]), 1.0, 1.0, 10.0, 0.1, phases="gas"  # type: ignore[arg-type]
        )

    # Empty cube still validates scalar parameters, phase, origin, box_size_kpc, and shapes.
    empty_cube = np.empty((0, 2, 2))
    assert bsp.splats_from_cube(empty_cube, 1.0e5, box_size_kpc=np.float64(50.0)) == []
    for kwargs in (
        {"box_size_kpc": (True, 1.0, 1.0)},
        {"box_size_kpc": (1.0, 2.0)},
        {"box_size_kpc": (1.0, -2.0, 3.0)},
        {"origin_kpc": "abc"},
        {"origin_kpc": (0.0, True, 0.0)},
        {"density_threshold": True},
        {"voxel_sigma_factor": True},
        {"opacity_kappa": False},
        {"phase": True},
        {"temp_cube": np.zeros((2, 2, 2))},
        {"metallicity_cube": np.zeros((2, 2, 2))},
    ):
        with pytest.raises(bsp.SplatFormatError):
            bsp.splats_from_cube(empty_cube, 1.0e5, **kwargs) if "temp_cube" not in kwargs else bsp.splats_from_cube(
                empty_cube, **kwargs
            )

    # Demo rejects float/bool/negative counts.
    for kw in ({"n_gas": 1.5}, {"n_filaments": True}, {"n_dust": -1}):
        with pytest.raises(bsp.SplatFormatError):
            bsp.build_demo_halo_splats(**kw)  # type: ignore[arg-type]


def test_bsp_binary_io_guards_atomic_write_and_cli_errors(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bsp = _load("build_astro_splat_pack")

    sp = bsp.AstroGaussianSplat.isotropic((1.0, 2.0, 3.0), 0.5, 10.0, 100.0, 0.2)
    # max_splats and prefix_splats reject bool, float, and negative values.
    for bad_lim in (-1, True, False, 1.5):
        with pytest.raises(bsp.SplatFormatError):
            bsp.write_splat_pack_bytes([sp], max_splats=bad_lim)  # type: ignore[arg-type]
    _, raw = bsp.write_splat_pack_bytes([sp])
    for bad_pref in (-1, True, False, 1.5):
        with pytest.raises(bsp.SplatFormatError):
            bsp.read_splat_pack_prefix(raw, bad_pref)  # type: ignore[arg-type]

    # Bounding radius overflow raises SplatFormatError without overflow crash.
    huge_sp = bsp.AstroGaussianSplat.isotropic((3.0e38, 3.0e38, 0.0), 1.0, 1.0, 1.0, 0.1)
    with pytest.raises(bsp.SplatFormatError, match="bounding_radius_kpc"):
        bsp.write_splat_pack_bytes([huge_sp])

    # Atomic write leaves no .tmp files, preserves existing mode, uses umask for new files, and rejects dir/empty path.
    old_umask = os.umask(0o022)
    try:
        out_file = tmp_path / "nested" / "ok.cgs-splat"
        bsp.write_splat_pack(out_file, [sp])
        assert out_file.exists() and _no_tmp_files(out_file.parent) == []
        assert stat.S_IMODE(out_file.stat().st_mode) == 0o644

        out_file.chmod(0o640)
        bsp.write_splat_pack(out_file, [sp])
        assert stat.S_IMODE(out_file.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)
    with pytest.raises(IsADirectoryError):
        bsp.write_splat_pack(out_file.parent, [sp])
    with pytest.raises(bsp.SplatFormatError):
        bsp.write_splat_pack("", [sp])

    # Compressed BinaryIO streams (gzip.open / BufferedReader over GzipFile) work for full and prefix reads.
    many_splats = [
        bsp.AstroGaussianSplat.isotropic((float(i), 0.0, 0.0), 0.5, float(i + 1), 100.0, 0.2)
        for i in range(30)
    ]
    expected_hdr, raw_many = bsp.write_splat_pack_bytes(many_splats)
    gz_path = tmp_path / "many.cgs-splat.gz"
    with gzip.open(gz_path, "wb") as gz_out:
        gz_out.write(raw_many)
    assert gz_path.stat().st_size < len(raw_many)
    with gzip.open(gz_path, "rb") as gz_in:
        got_hdr, got_splats = bsp.read_splat_pack(gz_in)
    assert got_hdr == expected_hdr and len(got_splats) == 30
    with gzip.open(gz_path, "rb") as gz_in:
        got_pref_hdr, got_pref_splats = bsp.read_splat_pack_prefix(gz_in, 25)
    assert got_pref_hdr == expected_hdr and len(got_pref_splats) == 25
    with gzip.open(gz_path, "rb") as gz_in, io.BufferedReader(gz_in) as wrapped_gz:
        _, got_wrapped = bsp.read_splat_pack(wrapped_gz)
    assert len(got_wrapped) == 30
    trunc_gz_path = tmp_path / "trunc.cgs-splat.gz"
    with gzip.open(trunc_gz_path, "wb") as gz_out:
        gz_out.write(raw_many[:-10])
    with gzip.open(trunc_gz_path, "rb") as gz_in:
        with pytest.raises(bsp.SplatFormatError, match="Truncated CGSSPLT1 payload"):
            bsp.read_splat_pack(gz_in)

    # Regular-file truncation guard rejects huge forged splat_count immediately without large read.
    forged_path = tmp_path / "forged.cgs-splat"
    hdr_body = bsp._HEADER_BODY_STRUCT.pack(
        bsp.SPLAT_PACK_MAGIC,
        bsp.SPLAT_PACK_VERSION,
        0,
        49_000_000,
        bsp.SPLAT_RECORD_BYTES,
        0,
        0.0,
        0.0,
    )
    forged_hdr = hdr_body + bsp.struct.pack("<I", bsp.crc32_ieee(hdr_body))
    forged_path.write_bytes(forged_hdr)
    with pytest.raises(bsp.SplatFormatError, match="Truncated CGSSPLT1 payload"):
        bsp.read_splat_pack(forged_path)
    with pytest.raises(bsp.SplatFormatError, match="Truncated CGSSPLT1 prefix"):
        bsp.read_splat_pack_prefix(forged_path, 100)

    # CLI rejects non-.npz (.npy), corrupt zip bytes, and empty files cleanly (exit 1, no traceback).
    npy_file = tmp_path / "array.npy"
    np.save(npy_file, np.zeros((2, 3)))
    corrupt_npz = tmp_path / "corrupt.npz"
    corrupt_npz.write_bytes(b"PK\x03\x04not-a-valid-zip")
    empty_npz = tmp_path / "empty.npz"
    empty_npz.write_bytes(b"")
    out_cli = tmp_path / "cli_out.cgs-splat"

    for mode in ("particles", "cube"):
        for bad_in in (npy_file, corrupt_npz, empty_npz):
            rc = bsp.main([mode, "--input", str(bad_in), "--output", str(out_cli)])
            cap = capsys.readouterr()
            assert rc == 1
            assert "ERROR:" in cap.err and "Traceback" not in cap.err

    # write_splat_pack_bytes and CLI verify both catch non-finite total_mass overflow without JSON crash.
    two_huge = [
        bsp.AstroGaussianSplat.isotropic((0.0, 0.0, 0.0), 1.0, 1.0e308, 10.0, 0.1),
        bsp.AstroGaussianSplat.isotropic((1.0, 0.0, 0.0), 1.0, 1.0e308, 10.0, 0.1),
    ]
    with pytest.raises(bsp.SplatFormatError):
        bsp.write_splat_pack_bytes(two_huge)
    overflow_payload = b"".join(bsp.encode_splat_record(s) for s in two_huge)
    overflow_hdr_body = bsp._HEADER_BODY_STRUCT.pack(
        bsp.SPLAT_PACK_MAGIC,
        bsp.SPLAT_PACK_VERSION,
        0,
        2,
        bsp.SPLAT_RECORD_BYTES,
        bsp.crc32_ieee(overflow_payload),
        1.0e308,
        1.0,
    )
    overflow_pack = tmp_path / "overflow_verify.cgs-splat"
    overflow_pack.write_bytes(
        overflow_hdr_body + bsp.struct.pack("<I", bsp.crc32_ieee(overflow_hdr_body)) + overflow_payload
    )
    rc_verify = bsp.main(["verify", str(overflow_pack)])
    cap_verify = capsys.readouterr()
    assert rc_verify == 1
    assert "ERROR:" in cap_verify.err and "Traceback" not in cap_verify.err

    # Subprocess smoke test confirms no unexpected warnings/tracebacks on corrupt .npz.
    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "build_astro_splat_pack.py"),
            "cube",
            "--input",
            str(corrupt_npz),
            "--output",
            str(out_cli),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 1
    assert "ERROR:" in proc.stderr and "Traceback" not in proc.stderr


# ---------------------------------------------------------------------------
# 2. scripts/build_salsa_compare_fixture.py
# ---------------------------------------------------------------------------


def test_bsf_api_url_cache_and_ray_index_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("h5py")
    bsf = _load("build_salsa_compare_fixture")

    # Path traversal, bad scheme/host, header injection, and bad tries are rejected before urlopen.
    monkeypatch.setattr(bsf, "CACHE", tmp_path / "cache")
    for bad_path in (
        "",
        "../secret",
        "foo/../../etc/passwd",
        "/leading/slash",
        "@evil.example/x",
        "a\\b.hdf5",
        "bad space.hdf5",
        "bad\npath.hdf5",
        "file.hdf5\x00.txt",
        "%2e%2e/secret",
        "foo/%2e%2e%2fsecret",
        "a%5cb.hdf5",
        "bad%0apath.hdf5",
    ):
        with pytest.raises(ValueError):
            bsf.api_get(bad_path, "key", tries=1)

    with pytest.raises(ValueError):
        bsf.api_get("ok.hdf5", "bad\nkey", tries=1)
    for bad_tries in (0, -1, True, 1.5):
        with pytest.raises(ValueError):
            bsf.api_get("ok.hdf5", "key", tries=bad_tries)  # type: ignore[arg-type]

    # Cache path rejects parent escape and unsafe names.
    with pytest.raises(ValueError):
        bsf._cache_path(tmp_path, "..")
    with pytest.raises(ValueError):
        bsf._cache_path(tmp_path, "a\\b")

    # Offline mocked urlopen writes atomically into cache and serves subsequent calls from cache.
    calls = 0

    class _FakeResp:
        def __init__(self, data: bytes) -> None:
            self._data = data

        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *args: object) -> bool:
            return False

        def read(self) -> bytes:
            return self._data

    def _fake_urlopen(req: Any, timeout: float = 0) -> _FakeResp:
        nonlocal calls
        calls += 1
        assert req.full_url.startswith("https://www.tng-project.org/api/TNG50-1/files/")
        assert req.headers["Api-key"] == "k1"
        assert timeout == 600
        return _FakeResp(b"HDF5PAYLOAD")

    monkeypatch.setattr(bsf.urllib.request, "urlopen", _fake_urlopen)
    first = bsf.api_get("voronoi_fullbox_TNG50-1_n1000d2_091.hdf5?index=1", "k1", tries=1)
    second = bsf.api_get("voronoi_fullbox_TNG50-1_n1000d2_091.hdf5?index=1", "k1", tries=1)
    assert first == b"HDF5PAYLOAD" and second == b"HDF5PAYLOAD"
    assert calls == 1
    assert _no_tmp_files(tmp_path / "cache") == []

    # Atomic writers preserve existing file permissions and use umask-respecting mode for new files.
    old_umask = os.umask(0o022)
    try:
        perm_bytes = tmp_path / "perm_bytes.bin"
        bsf._atomic_write_bytes(perm_bytes, b"abc")
        assert stat.S_IMODE(perm_bytes.stat().st_mode) == 0o644
        perm_bytes.chmod(0o640)
        bsf._atomic_write_bytes(perm_bytes, b"def")
        assert stat.S_IMODE(perm_bytes.stat().st_mode) == 0o640

        perm_gz = tmp_path / "perm_doc.json.gz"
        bsf._atomic_write_json_gz(perm_gz, {"ok": True})
        assert stat.S_IMODE(perm_gz.stat().st_mode) == 0o644
        perm_gz.chmod(0o640)
        bsf._atomic_write_json_gz(perm_gz, {"ok": False})
        assert stat.S_IMODE(perm_gz.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    # h5_from_bytes rejects empty bytes.
    with pytest.raises(ValueError, match="empty HDF5"):
        bsf.h5_from_bytes(b"")

    # ray_index rejects bad grid dimensions, bools, and out-of-range coordinates.
    for args in (
        (0, 0, 0, 4),
        (0, 0, 10, 3),
        (0, 0, 10, 0),
        (-1, 0, 8, 2),
        (8, 0, 8, 2),
        (True, 0, 8, 2),
        (0, 1.0, 8, 2),
    ):
        with pytest.raises(ValueError):
            bsf.ray_index(*args)  # type: ignore[arg-type]


def test_bsf_snapshot_geometry_window_rounded_and_build(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    h5py = pytest.importorskip("h5py")
    bsf = _load("build_salsa_compare_fixture")

    # Snapshot directory with glob metacharacters '[1]' still works cleanly.
    bracket_dir = tmp_path / "snap[1]"
    _write_two_chunk_snapshot(bracket_dir, counts=(2, 2), include_full_fields=True)
    snap = bsf.Snapshot(str(bracket_dir))
    assert int(snap.offsets[-1]) == 4

    # Malformed chunk filename and missing Header raise SystemExit cleanly.
    bad_name_dir = tmp_path / "bad_name"
    bad_name_dir.mkdir()
    (bad_name_dir / "snap_091.abc.hdf5").write_bytes(b"not-hdf5")
    with pytest.raises(SystemExit, match="invalid snapshot chunk filename"):
        bsf.Snapshot(str(bad_name_dir))

    bad_hdr_dir = tmp_path / "bad_hdr"
    bad_hdr_dir.mkdir()
    with h5py.File(bad_hdr_dir / "snap_091.0.hdf5", "w") as f:
        f.create_group("PartType0")
    with pytest.raises(SystemExit, match="invalid snapshot header"):
        bsf.Snapshot(str(bad_hdr_dir))

    # Snapshot.read rejects non-1D, float, and bool indices, and out-of-bounds columns.
    fields = {"density": ("Density", None)}
    for bad_inds in (np.zeros((1, 2), dtype=np.int64), np.array([1.5]), np.array([True])):
        with pytest.raises(ValueError):
            snap.read(bad_inds, fields)
    with pytest.raises(IndexError):
        snap.read([0], {"bad_col": ("Coordinates", 9)})

    # check_geometry rejects negative dl, bad box, non-finite ray_pos, missing/bad/non-positive cells.
    good_ray = {"dl": np.array([50.0, 50.0]), "total_dl": 100.0, "ray_pos": np.array([10.0, 10.0, 0.0])}
    good_cells = {
        "mass": np.array([1.0, 1.0]),
        "density": np.array([1e-3, 1e-3]),
        "x_pos": np.array([10.0, 10.0]),
        "y_pos": np.array([10.0, 10.0]),
        "z_pos": np.array([25.0, 75.0]),
    }
    bsf.check_geometry(good_ray, good_cells, 100.0)

    neg_dl_ray = dict(good_ray, dl=np.array([-50.0, 150.0]))
    with pytest.raises(SystemExit, match="non-negative"):
        bsf.check_geometry(neg_dl_ray, good_cells, 100.0)
    for bad_box in (0.0, -10.0, float("nan"), float("inf")):
        with pytest.raises(SystemExit, match="box size"):
            bsf.check_geometry(good_ray, good_cells, bad_box)
    for bad_pos in (np.array([10.0, 10.0]), np.array([float("nan"), 10.0, 0.0])):
        with pytest.raises(SystemExit, match="ray_pos"):
            bsf.check_geometry(dict(good_ray, ray_pos=bad_pos), good_cells, 100.0)
    with pytest.raises(SystemExit, match="missing required key"):
        bsf.check_geometry(good_ray, {"mass": good_cells["mass"]}, 100.0)
    with pytest.raises(SystemExit, match="strictly positive"):
        bsf.check_geometry(good_ray, dict(good_cells, density=np.array([0.0, 1e-3])), 100.0)
    with pytest.raises(SystemExit, match="must be finite"):
        bsf.check_geometry(good_ray, dict(good_cells, x_pos=np.array([float("nan"), 10.0])), 100.0)
    with pytest.raises(SystemExit, match="must be finite"):
        bsf.check_geometry(good_ray, dict(good_cells, mass=np.array([1.0])), 100.0)

    # salsa_window and rounded reject NaN/Inf, wrong shapes, and invalid int args.
    for bad_tau in (np.zeros((2, 2)), np.array([0.0, float("nan")]), np.array([0.0, float("inf")])):
        with pytest.raises(ValueError):
            bsf.salsa_window(bad_tau)
    with pytest.raises(ValueError):
        bsf.salsa_window(np.zeros(4), pad=-1)
    with pytest.raises(ValueError):
        bsf.salsa_window(np.zeros(4), pad=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        bsf.rounded(np.array([1.0, float("nan")]))
    with pytest.raises(ValueError):
        bsf.rounded(np.array([1.0]), sig=0)
    assert bsf.rounded(np.array([1.23456789]), sig=4) == [1.235]

    # load_ray validates missing datasets and mismatched lengths.
    monkeypatch.setattr(bsf, "api_get", lambda _p, _k: _make_ray_bytes(np.array([0, 1]), np.array([50.0]), np.zeros(3)))
    with pytest.raises(ValueError, match="same length"):
        bsf.load_ray(0, "k")
    with pytest.raises(ValueError):
        bsf.load_ray(-1, "k")

    # End-to-end offline build() writes valid gzip JSON atomically with no .tmp leftovers.
    ray_bytes = _make_ray_bytes(
        np.array([0, 1, 2, 3], dtype=np.int64),
        np.full(4, 25.0),
        np.array([10.0, 10.0, 0.0]),
        total_dl=100.0,
    )
    spec_map = {line: _make_spec_bytes(line) for line in bsf.LINES}

    def _fake_api_get(path: str, _key: str) -> bytes:
        if path.startswith(bsf.RAY_FILE):
            return ray_bytes
        for line, ion in bsf.LINES.items():
            if f"_{ion}.hdf5" in path:
                return spec_map[line]
        raise AssertionError(f"unexpected path: {path}")

    monkeypatch.setattr(bsf, "api_get", _fake_api_get)
    out_gz = tmp_path / "fixture.json.gz"
    bsf.build(str(bracket_dir), [42], "k", out_gz)
    assert out_gz.exists() and _no_tmp_files(tmp_path) == []
    with gzip.open(out_gz, "rt", encoding="utf-8") as f:
        doc = json.load(f)
    assert doc["header"]["box_size_ckpc_h"] == 100.0
    assert len(doc["sightlines"]) == 1 and doc["sightlines"][0]["index"] == 42

    # Malformed spectrum HDF5 raises SystemExit cleanly without overwriting out_gz.
    bad_spec = _make_spec_bytes("CIV_1548", bad="nan_tau")
    monkeypatch.setattr(
        bsf,
        "api_get",
        lambda path, _k: ray_bytes if path.startswith(bsf.RAY_FILE) else bad_spec,
    )
    with pytest.raises(SystemExit, match="invalid tau array"):
        bsf.build(str(bracket_dir), [42], "k", out_gz)
    assert _no_tmp_files(tmp_path) == []

    # main() returns 2 for missing/control-char API key and 1 when --cache points to a regular file.
    monkeypatch.delenv("TNG_API_KEY", raising=False)
    monkeypatch.setattr(sys, "argv", ["build_salsa_compare_fixture.py", "--snapdir", str(bracket_dir)])
    assert bsf.main() == 2
    monkeypatch.setenv("TNG_API_KEY", "bad\nkey")
    assert bsf.main() == 2
    cache_as_file = tmp_path / "not_a_dir"
    cache_as_file.write_text("x", encoding="utf-8")
    monkeypatch.setenv("TNG_API_KEY", "good-key")
    monkeypatch.setattr(
        sys,
        "argv",
        ["build_salsa_compare_fixture.py", "--snapdir", str(bracket_dir), "--cache", str(cache_as_file)],
    )
    assert bsf.main() == 1


def test_bsf_select_validates_group_shapes_and_header(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    h5py = pytest.importorskip("h5py")
    bsf = _load("build_salsa_compare_fixture")

    bad_hh = tmp_path / "bad_hh"
    _write_two_chunk_snapshot(bad_hh, counts=(2, 2), hubble_param=0.0)
    with pytest.raises(SystemExit, match="invalid HubbleParam/BoxSize"):
        bsf.select(str(bad_hh), str(tmp_path), "k")

    snapdir = tmp_path / "snap_sel"
    _write_two_chunk_snapshot(snapdir, counts=(2, 2), include_full_fields=True)
    grp_bad = tmp_path / "grp_bad"
    grp_bad.mkdir()
    with h5py.File(grp_bad / "fof_subhalo_tab_091.0.hdf5", "w") as f:
        g = f.create_group("Group")
        g.create_dataset("GroupPos", data=np.zeros((2, 3)))
        g.create_dataset("Group_M_Crit200", data=np.zeros(1))
        g.create_dataset("Group_R_Crit200", data=np.zeros(2))
    with pytest.raises(SystemExit, match="malformed Group dataset shapes"):
        bsf.select(str(snapdir), str(grp_bad), "k")

    # Non-finite halo positions/masses are skipped cleanly while valid halo is selected.
    grp_ok = tmp_path / "grp_ok"
    grp_ok.mkdir()
    with h5py.File(grp_ok / "fof_subhalo_tab_091.0.hdf5", "w") as f:
        g = f.create_group("Group")
        g.create_dataset("GroupPos", data=np.array([[float("nan"), 0.0, 0.0], [10.0, 10.0, 10.0]]))
        g.create_dataset("Group_M_Crit200", data=np.array([100.0, 67.74]))
        g.create_dataset("Group_R_Crit200", data=np.array([5.0, 5.0]))
    ray_bytes = _make_ray_bytes(np.array([0, 1], dtype=np.int64), np.array([50.0, 50.0]), np.zeros(3))
    ovi_bytes = _make_spec_bytes("OVI_1031", ew=0.25)
    monkeypatch.setattr(
        bsf,
        "api_get",
        lambda path, _k: ray_bytes if path.startswith(bsf.RAY_FILE) else ovi_bytes,
    )
    chosen = bsf.select(str(snapdir), str(grp_ok), "k", want=1)
    assert len(chosen) == 1
    with pytest.raises(ValueError):
        bsf.select(str(snapdir), str(grp_ok), "k", want=0)


# ---------------------------------------------------------------------------
# 3. scripts/salsa_live_index.py
# ---------------------------------------------------------------------------


def test_salsa_live_index_validation_and_error_hygiene(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    sli = _load("salsa_live_index")

    # URL validation blocks non-HTTPS, wrong host, userinfo/@ tricks, traversal, and control chars.
    assert sli._validate_url("https://www.tng-project.org/data/spectra/") == "https://www.tng-project.org/data/spectra/"
    for bad_url in (
        "",
        "http://www.tng-project.org/data/spectra/",
        "file:///etc/passwd",
        "https://evil.example/data/spectra/",
        "https://www.tng-project.org@evil.example/data/spectra/",
        "https://www.tng-project.org/api/../secret",
        "https://www.tng-project.org/api/%2e%2e/secret",
        "https://www.tng-project.org/api/%2e%2e%2fsecret",
        "https://www.tng-project.org/a\\b",
        "https://www.tng-project.org/a%5cb",
        "https://www.tng-project.org/a\nb",
    ):
        with pytest.raises(ValueError):
            sli.get(bad_url)

    with pytest.raises(ValueError):
        sli.get("https://www.tng-project.org/api/TNG50-1/files/abs_spectra/", key="bad\nkey")

    # _safe_filename strips query/fragment and rejects traversal, empty, dotfiles, and control chars.
    assert sli._safe_filename("https://example/abs_spectra_a.hdf5?dl=1#x") == "abs_spectra_a.hdf5"
    for bad_name in (
        None,
        123,
        "",
        "   ",
        "https://example/dir/",
        "https://example/..",
        "https://example/../evil.hdf5",
        "https://example/.hidden.hdf5",
        "https://example/a..b.hdf5",
        "https://example/a\nb.hdf5",
        "https://example/a\x00b.hdf5",
        "https://example/bad name.hdf5",
    ):
        assert sli._safe_filename(bad_name) is None

    # Initial index fetch error returns exit code 1 with clean stderr message (no traceback).
    monkeypatch.setattr(sli, "get", lambda _url, key=None: (_ for _ in ()).throw(urllib.error.URLError("offline")))
    assert sli.main() == 1
    cap = capsys.readouterr()
    assert "index fetch failed:" in cap.err and "Traceback" not in cap.err

    # Per-simulation URLError / TimeoutError / UnicodeDecodeError are reported cleanly and skipped.
    html = '<a href="/api/TNG50-1/files/abs_spectra_TNG50-1_z0.1.hdf5">1</a>'

    def _fake_get(url: str, key: str | None = None) -> str:
        if "/data/spectra/" in url:
            return html
        if "TNG50-1/files/abs_spectra" in url:
            raise urllib.error.URLError("dns down")
        if "TNG50-1/files/abs_integrals" in url:
            raise TimeoutError("timed out")
        if "TNG100-1/files/abs_spectra" in url:
            raise UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")
        if "TNG100-1/files/abs_integrals" in url:
            return json.dumps(
                {
                    "files": [
                        "https://example/dir/",
                        "https://example/../escape.hdf5",
                        "https://example/abs_spectra_clean.hdf5?foo=bar",
                        "https://example/bad\nevil.hdf5",
                    ]
                }
            )
        return json.dumps({"files": []})

    monkeypatch.setenv("TNG_API_KEY", "  secret  ")
    monkeypatch.setattr(sli, "get", _fake_get)
    assert sli.main() == 0
    cap = capsys.readouterr()
    assert cap.out.splitlines() == ["abs_spectra_TNG50-1_z0.1.hdf5", "abs_spectra_clean.hdf5"]
    assert "TNG50-1 abs_spectra:" in cap.err
    assert "TNG50-1 abs_integrals:" in cap.err
    assert "TNG100-1 abs_spectra:" in cap.err

    # Whitespace-only TNG_API_KEY skips API listing calls altogether.
    called_urls: list[str] = []
    monkeypatch.setenv("TNG_API_KEY", "   ")
    monkeypatch.setattr(sli, "get", lambda url, key=None: (called_urls.append(url), html)[1])
    assert sli.main() == 0
    assert called_urls == ["https://www.tng-project.org/data/spectra/"]
