"""Offline edge-case and hardening unit tests for build_offline_preview_pack, convert_the_well_ism, and pack_hybrid_zoom."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import struct
import sys
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str, suffix: str = "r8_t9w7_g") -> Any:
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


def _write_well_hdf5(
    path: Path,
    *,
    n: int = 4,
    n_traj: int = 2,
    n_steps: int = 3,
    centered: bool = False,
) -> None:
    h5py = pytest.importorskip("h5py")
    rng = np.random.default_rng(123)
    density = rng.uniform(0.1, 2.0, size=(n_traj, n_steps, n, n, n)).astype(np.float32)
    temperature = rng.uniform(10.0, 1.0e5, size=(n_traj, n_steps, n, n, n)).astype(np.float32)
    pressure = (density * temperature * 1.868e-4).astype(np.float32)
    velocity = rng.normal(0.0, 5.0, size=(n_traj, n_steps, n, n, n, 3)).astype(np.float32)
    times = np.linspace(0.0, 0.2, n_steps, dtype=np.float32)
    if centered and n > 1:
        axis = (-1.0 + (np.arange(n, dtype=np.float64) + 0.5) * (2.0 / n)).astype(np.float32)
    elif n == 1:
        axis = np.array([0.0], dtype=np.float32)
    else:
        axis = np.linspace(-1.0, 1.0, n, dtype=np.float32)

    with h5py.File(path, "w") as f:
        f.attrs["n_trajectories"] = n_traj
        dims = f.create_group("dimensions")
        dims.create_dataset("time", data=times)
        dims.create_dataset("x", data=axis)
        dims.create_dataset("y", data=axis)
        dims.create_dataset("z", data=axis)
        scalars = f.create_group("scalars")
        scalars.create_dataset("Msun", data=np.float32(0.1))
        scalars.create_dataset("rho0", data=np.float32(44.5))
        scalars.create_dataset("T0", data=np.float32(100.0))
        scalars.create_dataset("Z", data=np.float32(1.0))
        t0 = f.create_group("t0_fields")
        t0.create_dataset("density", data=density)
        t0.create_dataset("temperature", data=temperature)
        t0.create_dataset("pressure", data=pressure)
        t1 = f.create_group("t1_fields")
        t1.create_dataset("velocity", data=velocity)


def _write_cells_dir(phz: Any, root: Path, n: int = 12) -> tuple[Path, Path]:
    cells_dir = root / "cells"
    cells_dir.mkdir(parents=True, exist_ok=True)
    pos, h, m, vals, vel, vol = phz.synthetic_cells(n, seed=19)
    np.save(cells_dir / "cells_pos_disk.npy", pos)
    np.save(cells_dir / "cells_h.npy", h)
    np.save(cells_dir / "cells_m.npy", m)
    np.save(cells_dir / "cells_V_cm3.npy", vol)
    for k in phz.LOG_FIELDS:
        np.save(cells_dir / f"cells_{k}.npy", vals[k])
    vel_path = root / "cells_vel_disk.npy"
    np.save(vel_path, vel)
    return cells_dir, vel_path


# ---------------------------------------------------------------------------
# 1. scripts/build_offline_preview_pack.py
# ---------------------------------------------------------------------------


def test_bopp_key_and_downsample_validation() -> None:
    bopp = _load("build_offline_preview_pack")

    assert bopp.parse_canonical_key("suite/snap/L12/SB_OVI") == ("suite/snap", 12, "SB_OVI")
    for bad_key in (123, None, "missing", "obj/Lx/f", "obj/L-1/f", "obj/L0/a/b", "obj/L0/ "):
        with pytest.raises(ValueError):
            bopp.parse_canonical_key(bad_key)  # type: ignore[arg-type]

    for args in (
        ("", 0, "d"),
        ("   ", 0, "d"),
        ("a\x00b", 0, "d"),
        ("a", 0, "x\x00y"),
        ("x" * 257, 0, "d"),
        ("a", 0, "y" * 257),
        ("a", -1, "d"),
        ("a", 65536, "d"),
        ("a", True, "d"),
        ("a", 1.5, "d"),
    ):
        with pytest.raises(ValueError):
            bopp.validate_key_parts(*args)  # type: ignore[arg-type]

    # Exact half-up rounding: (4*200 + 4*0 + 4)//8 = 100 and (1*1 + 4)//8 = 0, (4*1 + 4)//8 = 1
    cube = np.zeros((2, 2, 2), dtype=np.uint8)
    cube[0, 0, :] = 1
    cube[0, 1, :] = 1
    assert int(bopp.downsample_2x2x2(cube)[0, 0, 0]) == 1
    cube[0, 1, 1] = 0
    assert int(bopp.downsample_2x2x2(cube)[0, 0, 0]) == 0

    # 2-channel and 3-channel 4D cubes work; odd dims, 5D, empty, and singleton 4D fail
    c3 = np.full((4, 4, 4, 3), 77, dtype=np.uint8)
    out3 = bopp.downsample_volume(c3, target_dim=2)
    assert out3.shape == (2, 2, 2, 3) and np.all(out3 == 77)
    same = bopp.downsample_volume(c3, target_dim=4)
    assert same.shape == (4, 4, 4, 3) and same is not c3

    for bad_cube in (
        np.zeros((3, 2, 2), dtype=np.uint8),
        np.zeros((0, 0, 0), dtype=np.uint8),
        np.zeros((2, 2, 2, 1), dtype=np.uint8),
        np.zeros((2, 2, 2, 5), dtype=np.uint8),
        np.zeros((2, 2), dtype=np.uint8),
        np.zeros((2, 2, 2), dtype=np.float32),
    ):
        with pytest.raises(ValueError):
            bopp.downsample_2x2x2(bad_cube)

    valid = np.zeros((4, 4, 4), dtype=np.uint8)
    for bad_td in (True, False, 4.0, 0, -1, 65536, 3, 8):
        with pytest.raises(ValueError):
            bopp.downsample_volume(valid, target_dim=bad_td)  # type: ignore[arg-type]


def test_bopp_compress_decompress_and_synthetic_guards(monkeypatch: pytest.MonkeyPatch) -> None:
    bopp = _load("build_offline_preview_pack")

    raw = b"cgspack-payload-0123456789"
    comp = bopp.compress_payload(memoryview(raw), bopp.CODEC_ZLIB, level=6)
    assert bopp.decompress_payload(bytearray(comp), bopp.CODEC_ZLIB, len(raw)) == raw
    assert bopp.compress_payload(bytearray(raw), bopp.CODEC_NONE) == raw
    assert bopp.decompress_payload(raw, bopp.CODEC_NONE, len(raw)) == raw

    for bad_args in (
        ("not-bytes", bopp.CODEC_NONE, 0),
        (raw, True, 0),
        (raw, 99, 0),
        (raw, bopp.CODEC_ZLIB, True),
        (raw, bopp.CODEC_ZLIB, 10),
        (raw, bopp.CODEC_ZLIB, -1),
    ):
        with pytest.raises(ValueError):
            bopp.compress_payload(*bad_args)  # type: ignore[arg-type]

    for bad_decomp in (
        ("not-bytes", bopp.CODEC_NONE, 1),
        (raw, True, len(raw)),
        (raw, bopp.CODEC_NONE, True),
        (raw, bopp.CODEC_NONE, -1),
        (raw, bopp.CODEC_NONE, len(raw) + 1),
        (b"", bopp.CODEC_ZLIB, 0),
        (comp + b"\x00", bopp.CODEC_ZLIB, len(raw)),
        (comp[:-2], bopp.CODEC_ZLIB, len(raw)),
        (raw, 77, len(raw)),
    ):
        with pytest.raises(bopp.PackFormatError):
            bopp.decompress_payload(*bad_decomp)  # type: ignore[arg-type]

    monkeypatch.setattr(bopp, "MAX_ENTRY_COMPRESSED_BYTES", 4)
    with pytest.raises(bopp.PackFormatError, match="compressed_len"):
        bopp.decompress_payload(b"12345", bopp.CODEC_NONE, 5)

    for kwargs in (
        {"dim": True},
        {"dim": 0},
        {"dim": 2.0},
        {"channels": True},
        {"channels": 1.0},
        {"channels": 4.0},
        {"channels": 2},
        {"seed": True},
        {"seed": 1.5},
    ):
        with pytest.raises(ValueError):
            bopp.generate_synthetic_halo_cube(**kwargs)  # type: ignore[arg-type]
    c1 = bopp.generate_synthetic_halo_cube(dim=8, channels=1, seed=5)
    c4 = bopp.generate_synthetic_halo_cube(dim=8, channels=4, seed=5)
    assert c1.shape == (8, 8, 8) and c4.shape == (8, 8, 8, 4)


def test_bopp_atomic_write_reader_lookup_and_verify_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bopp = _load("build_offline_preview_pack")
    cube = bopp.generate_synthetic_halo_cube(dim=8, channels=1, seed=1)
    out = tmp_path / "ok.cgspack"
    bopp.build_pack([bopp.VolumeItem("halo/01", cube, level=2, field="density")], out, target_dim=8)
    assert _no_tmp_files(tmp_path) == []

    # Invalid build_pack args
    for bad_kw in (
        {"target_dim": True},
        {"target_dim": 0},
        {"compression_level": True},
        {"compression_level": 10},
        {"codec": "lz4"},
    ):
        with pytest.raises(ValueError):
            bopp.build_pack([], tmp_path / "bad.cgspack", **bad_kw)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        bopp.build_pack([], "bad\x00.cgspack")
    with pytest.raises(ValueError):
        bopp.build_pack([], "   ")

    # Failed os.replace leaves no stray .tmp file and does not overwrite existing archive
    original_bytes = out.read_bytes()

    def _boom_replace(_src: Any, _dst: Any) -> None:
        raise OSError("simulated replace failure")

    with monkeypatch.context() as mp:
        mp.setattr(bopp.os, "replace", _boom_replace)
        with pytest.raises(OSError, match="simulated replace failure"):
            bopp.build_pack([bopp.VolumeItem("halo/02", cube, level=0, field="density")], out, target_dim=8)
    assert out.read_bytes() == original_bytes
    assert _no_tmp_files(tmp_path) == []

    # Reader rejects NUL path, directory, and tiny file
    with pytest.raises(ValueError):
        bopp.PackReader("bad\x00.cgspack")
    with pytest.raises(bopp.PackFormatError, match="regular file"):
        bopp.PackReader(tmp_path)
    tiny = tmp_path / "tiny.cgspack"
    tiny.write_bytes(b"CGSPACK1")
    with pytest.raises(bopp.PackFormatError, match="too small"):
        bopp.PackReader(tiny)

    # lookup edge cases
    with bopp.PackReader(out) as r:
        assert r.lookup("halo/01", 2, "density") is not None
        assert r.lookup(("halo/01", 2, "density")) is not None
        with pytest.raises(ValueError, match="both be provided"):
            r.lookup("halo/01", level=2)
        with pytest.raises(ValueError, match="both be provided"):
            r.lookup("halo/01", field="density")
        with pytest.raises(ValueError, match="3 elements"):
            r.lookup(("halo/01", 2))  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="integer"):
            r.lookup("halo/01", True, "density")  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="integer"):
            r.lookup(("halo/01", -1, "density"))
        with pytest.raises(TypeError):
            r.lookup(("halo/01", 0, 123))  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            r.lookup(123, 0, "density")  # type: ignore[arg-type]

    # verify_pack rejects bool/negative lookup_iterations
    for bad_iters in (True, False, -1, 1.5):
        with pytest.raises(ValueError):
            bopp.verify_pack(out, lookup_iterations=bad_iters)  # type: ignore[arg-type]


def test_bopp_raw_shape_load_volume_and_manifest_traversal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    bopp = _load("build_offline_preview_pack")

    # _parse_raw_shape rejects empty tokens and bad counts
    assert bopp._parse_raw_shape("4, 4, 4") == (4, 4, 4)
    for bad_spec in ("4,,4,4", "4,4,4,", "4,4", "4,4,4,1", "4,4,4,5", "0,4,4", "-4,4,4"):
        with pytest.raises(ValueError):
            bopp._parse_raw_shape(bad_spec)

    # _infer_raw_shape rejects negative dims whose product matches byte_len, bools, wrong rank
    for bad_shape in ((-1, -1, 1), (0, 1, 1), (True, 1, 1), (1, 1), (1, 1, 1, 1)):
        with pytest.raises(ValueError):
            bopp._infer_raw_shape(1, bad_shape)  # type: ignore[arg-type]

    # load_volume_file rejects NUL, directory, unsupported extension, object .npy, oversized .raw/.npz
    with pytest.raises(ValueError):
        bopp.load_volume_file("bad\x00.npy")
    with pytest.raises(ValueError, match="regular file"):
        bopp.load_volume_file(tmp_path)
    bad_ext = tmp_path / "data.txt"
    bad_ext.write_text("hi", encoding="utf-8")
    with pytest.raises(ValueError, match="unsupported"):
        bopp.load_volume_file(bad_ext)
    obj_npy = tmp_path / "obj.npy"
    np.save(obj_npy, np.array([{"a": 1}], dtype=object), allow_pickle=True)
    with pytest.raises(ValueError):
        bopp.load_volume_file(obj_npy)

    raw_f = tmp_path / "small.raw"
    raw_f.write_bytes(b"\x01" * 8)
    npz_f = tmp_path / "small.npz"
    np.savez(npz_f, d=np.zeros((2, 2, 2), dtype=np.uint8))
    with monkeypatch.context() as mp:
        mp.setattr(bopp, "MAX_ENTRY_RAW_BYTES", 4)
        with pytest.raises(ValueError, match="safety limit"):
            bopp.load_volume_file(raw_f, raw_shape=(2, 2, 2))
    # Trigger npz member uncompressed size guard via a patched ZipInfo cap
    with monkeypatch.context() as mp:
        real_load = bopp.np.load

        class _FakeInfo:
            filename = "huge.npy"
            file_size = 10**12

        class _FakeZip:
            def infolist(self) -> list[_FakeInfo]:
                return [_FakeInfo()]

        class _FakeNpz:
            files = ["d"]
            zip = _FakeZip()

            def __enter__(self) -> _FakeNpz:
                return self

            def __exit__(self, *_a: object) -> None:
                return None

            def __getitem__(self, _k: str) -> np.ndarray:
                return np.zeros((2, 2, 2), dtype=np.uint8)

        mp.setattr(bopp.np, "load", lambda p, **kw: _FakeNpz() if str(p).endswith(".npz") else real_load(p, **kw))
        with pytest.raises(ValueError, match="uncompressed size"):
            bopp.load_volume_file(npz_f)

    # Manifest traversal via '..' and via symlink escaping manifest directory
    secret_dir = tmp_path / "outside"
    secret_dir.mkdir()
    secret_cube = secret_dir / "secret.npy"
    np.save(secret_cube, np.zeros((4, 4, 4), dtype=np.uint8))

    man_dir = tmp_path / "bundle"
    man_dir.mkdir()
    link_cube = man_dir / "escape.npy"
    os.symlink(secret_cube, link_cube)

    out_pack = tmp_path / "out.cgspack"
    for bad_entries in (
        [{"path": "../outside/secret.npy"}],
        [{"path": "escape.npy"}],
        [{"path": "a\x00b.npy"}],
        [{"path": "x.npy", "level": True}],
        [{"path": "x.npy", "level": 1.5}],
        [{"path": "x.npy", "object_id": 123}],
        [{"path": "x.npy", "field": ["density"]}],
    ):
        man = man_dir / "manifest.json"
        man.write_text(json.dumps(bad_entries), encoding="utf-8")
        rc = bopp.main(["--manifest", str(man), "--output", str(out_pack)])
        assert rc == 2
        err = capsys.readouterr().err
        assert "CGSPACK1 build FAILED" in err
        assert "Traceback" not in err

    # Verify --json-report failure (path is a directory) returns exit 2 cleanly
    bopp.build_pack([], out_pack, target_dim=4)
    rc_v = bopp.main(["--verify", str(out_pack), "--json-report", str(tmp_path)])
    assert rc_v == 2
    assert "CGSPACK1 verify FAILED" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 2. scripts/convert_the_well_ism.py
# ---------------------------------------------------------------------------


def test_well_helpers_scalars_axes_and_sha(tmp_path: Path) -> None:
    h5py = pytest.importorskip("h5py")
    conv = _load("convert_the_well_ism")

    sample = tmp_path / "data.bin"
    sample.write_bytes(b"hello-well")
    assert conv.sha256_file(sample) == hashlib.sha256(b"hello-well").hexdigest()
    with pytest.raises(ValueError):
        conv.sha256_file(Path("bad\x00.bin"))
    with pytest.raises(ValueError, match="regular file"):
        conv.sha256_file(tmp_path)

    for bad_arr in (np.array([True]), np.array(["x"]), np.array([1 + 2j]), np.array([np.nan]), np.array([np.inf])):
        with pytest.raises(ValueError):
            conv._require_finite("f", bad_arr)
    conv._require_finite("f", np.array([1, 2, 3], dtype=np.int32))

    # _axis_to_cell_centers_kpc edge cases
    assert conv._axis_to_cell_centers_kpc("x", np.array([0.0])).tolist() == [0.0]
    for bad_axis in (
        np.array([]),
        np.zeros((2, 2)),
        np.array([0.0, np.nan]),
        np.array([True, False]),
        np.array([1.5]),
        np.array([1.0, -1.0]),
        np.array([-1.0, 0.0, 0.2, 1.0]),
        np.array([-0.5, 0.0, 0.5]),
        np.array([-1.0e308, 1.0e308]),
    ):
        with pytest.raises(ValueError):
            conv._axis_to_cell_centers_kpc("x", bad_axis)

    # _read_scalar_float edge cases
    h5_path = tmp_path / "scalars.h5"
    with h5py.File(h5_path, "w") as f:
        f.create_group("scalars/as_group")
        f.create_dataset("scalars/empty", data=np.array([], dtype=np.float32))
        f.create_dataset("scalars/multi", data=np.array([2.5, 9.9], dtype=np.float32))
        f.create_dataset("scalars/flag", data=np.bool_(True))
        f.create_dataset("scalars/nan", data=np.float32(np.nan))
        f.create_dataset("scalars/str", data=b"abc")
        f.attrs["bool_attr"] = True
        f.attrs["nan_attr"] = float("inf")
        assert conv._read_scalar_float(f, "scalars/missing", "missing", 1.25) == pytest.approx(1.25)
        assert conv._read_scalar_float(f, "scalars/multi", "multi", 0.0) == pytest.approx(2.5)
        for p, attr in (
            ("scalars/as_group", "x"),
            ("scalars/empty", "x"),
            ("scalars/flag", "x"),
            ("scalars/nan", "x"),
            ("scalars/str", "x"),
            ("scalars/missing", "bool_attr"),
            ("scalars/missing", "nan_attr"),
        ):
            with pytest.raises(ValueError):
                conv._read_scalar_float(f, p, attr, 1.0)


def test_well_convert_snapshot_hardening_external_link_and_atomic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    h5py = pytest.importorskip("h5py")
    conv = _load("convert_the_well_ism")

    good = tmp_path / "good.hdf5"
    _write_well_hdf5(good, n=4, n_traj=2, n_steps=3)

    # out_dir must NOT be created when validation fails
    bad_out = tmp_path / "never_created"
    with pytest.raises(ValueError, match="integer"):
        conv.convert_snapshot(good, bad_out, traj=True, timestep=0)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="integer"):
        conv.convert_snapshot(good, bad_out, traj=0, timestep=1.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="out of range"):
        conv.convert_snapshot(good, bad_out, traj=5, timestep=0)
    with pytest.raises(ValueError):
        conv.convert_snapshot(Path("bad\x00.h5"), bad_out)
    with pytest.raises(ValueError, match="regular file"):
        conv.convert_snapshot(tmp_path, bad_out)
    assert not bad_out.exists()

    # MAX_GRID_DIM guard
    with monkeypatch.context() as mp:
        mp.setattr(conv, "MAX_GRID_DIM", 2)
        with pytest.raises(ValueError, match="MAX_GRID_DIM"):
            conv.convert_snapshot(good, bad_out, traj=0, timestep=0)
    assert not bad_out.exists()

    # HDF5 ExternalLink rejection (both dataset-level and parent-group-level)
    target_h5 = tmp_path / "target.hdf5"
    _write_well_hdf5(target_h5, n=4, n_traj=1, n_steps=1)
    ext_ds = tmp_path / "ext_ds.hdf5"
    _write_well_hdf5(ext_ds, n=4, n_traj=1, n_steps=1)
    with h5py.File(ext_ds, "r+") as f:
        del f["t0_fields/density"]
        f["t0_fields/density"] = h5py.ExternalLink(str(target_h5), "/t0_fields/density")
    with pytest.raises(ValueError, match="external link"):
        conv.convert_snapshot(ext_ds, bad_out, traj=0, timestep=0)

    ext_grp = tmp_path / "ext_grp.hdf5"
    _write_well_hdf5(ext_grp, n=4, n_traj=1, n_steps=1)
    with h5py.File(ext_grp, "r+") as f:
        del f["t0_fields"]
        f["t0_fields"] = h5py.ExternalLink(str(target_h5), "/t0_fields")
    with pytest.raises(ValueError, match="external link"):
        conv.convert_snapshot(ext_grp, bad_out, traj=0, timestep=0)

    # HDF5 SoftLink -> ExternalLink (direct, group-level, and relative)
    soft_ext = tmp_path / "soft_ext.hdf5"
    _write_well_hdf5(soft_ext, n=4, n_traj=1, n_steps=1)
    with h5py.File(soft_ext, "r+") as f:
        del f["t0_fields/density"]
        f.create_group("hidden")
        f["hidden/ext"] = h5py.ExternalLink(str(target_h5), "/t0_fields/density")
        f["t0_fields/density"] = h5py.SoftLink("/hidden/ext")
    with pytest.raises(ValueError, match="external link"):
        conv.convert_snapshot(soft_ext, bad_out, traj=0, timestep=0)

    soft_rel_grp = tmp_path / "soft_rel_grp.hdf5"
    _write_well_hdf5(soft_rel_grp, n=4, n_traj=1, n_steps=1)
    with h5py.File(soft_rel_grp, "r+") as f:
        del f["t0_fields"]
        f.create_group("hidden")
        f["hidden/ext_grp"] = h5py.ExternalLink(str(target_h5), "/t0_fields")
        f["t0_fields"] = h5py.SoftLink("hidden/ext_grp")
    with pytest.raises(ValueError, match="external link"):
        conv.convert_snapshot(soft_rel_grp, bad_out, traj=0, timestep=0)

    # HDF5 treats ".." as a literal group name, not parent traversal (must not collapse with normpath)
    soft_dotdot = tmp_path / "soft_dotdot.hdf5"
    _write_well_hdf5(soft_dotdot, n=4, n_traj=1, n_steps=1)
    with h5py.File(soft_dotdot, "r+") as f:
        del f["t0_fields/density"]
        g = f.create_group("a/..")
        g["ext"] = h5py.ExternalLink(str(target_h5), "/t0_fields/density")
        f["t0_fields/density"] = h5py.SoftLink("/a/../ext")
    with pytest.raises(ValueError, match="external link"):
        conv.convert_snapshot(soft_dotdot, bad_out, traj=0, timestep=0)

    # Defense-in-depth: _validate_hdf5_dataset rejects datasets resolved from a different HDF5 file ID
    with h5py.File(good, "r") as fg, h5py.File(target_h5, "r") as ft:
        with pytest.raises(ValueError, match="external file"):
            conv._validate_hdf5_dataset(ft["t0_fields/density"], "t0_fields/density", fg)

    # Cyclic SoftLink rejection
    soft_cyc = tmp_path / "soft_cyc.hdf5"
    _write_well_hdf5(soft_cyc, n=4, n_traj=1, n_steps=1)
    with h5py.File(soft_cyc, "r+") as f:
        del f["t0_fields/density"]
        f["t0_fields/density"] = h5py.SoftLink("/t0_fields/loop")
        f["t0_fields/loop"] = h5py.SoftLink("/t0_fields/density")
    with pytest.raises(ValueError, match="cyclic"):
        conv.convert_snapshot(soft_cyc, bad_out, traj=0, timestep=0)

    # Safe internal SoftLink remains allowed
    soft_ok = tmp_path / "soft_ok.hdf5"
    _write_well_hdf5(soft_ok, n=2, n_traj=1, n_steps=1)
    with h5py.File(soft_ok, "r+") as f:
        data = f["t0_fields/density"][...]
        del f["t0_fields/density"]
        f.create_group("internal")
        f["internal/density"] = data
        f["t0_fields/density"] = h5py.SoftLink("/internal/density")
    soft_ok_out = tmp_path / "soft_ok_out"
    assert conv.convert_snapshot(soft_ok, soft_ok_out, traj=0, timestep=0)["cgs1"]["num_cells"] == 8

    # HDF5 VirtualDataset backed by external VirtualSource (in field and scalar datasets)
    vds_field = tmp_path / "vds_field.hdf5"
    _write_well_hdf5(vds_field, n=2, n_traj=1, n_steps=1)
    with h5py.File(vds_field, "r+") as f:
        del f["t0_fields/density"]
        layout = h5py.VirtualLayout(shape=(1, 1, 2, 2, 2), dtype=np.float32)
        layout[...] = h5py.VirtualSource(str(target_h5), "/t0_fields/density", shape=(1, 1, 4, 4, 4))[0:1, 0:1, 0:2, 0:2, 0:2]
        f.create_virtual_dataset("t0_fields/density", layout)
    with pytest.raises(ValueError, match="virtual dataset"):
        conv.convert_snapshot(vds_field, bad_out, traj=0, timestep=0)

    vds_scalar = tmp_path / "vds_scalar.hdf5"
    _write_well_hdf5(vds_scalar, n=2, n_traj=1, n_steps=1)
    with h5py.File(vds_scalar, "r+") as f:
        del f["scalars/Z"]
        layout_s = h5py.VirtualLayout(shape=(1,), dtype=np.float32)
        layout_s[...] = h5py.VirtualSource(str(target_h5), "/scalars/Z", shape=())[()]
        f.create_virtual_dataset("scalars/Z", layout_s)
    with pytest.raises(ValueError, match="virtual dataset"):
        conv.convert_snapshot(vds_scalar, bad_out, traj=0, timestep=0)

    # HDF5 external-storage dataset rejection
    raw_ext = tmp_path / "raw_ext.bin"
    raw_ext.write_bytes(np.ones((1, 1, 2, 2, 2), dtype=np.float32).tobytes())
    ext_storage = tmp_path / "ext_storage.hdf5"
    _write_well_hdf5(ext_storage, n=2, n_traj=1, n_steps=1)
    with h5py.File(ext_storage, "r+") as f:
        del f["t0_fields/density"]
        f.create_dataset("t0_fields/density", shape=(1, 1, 2, 2, 2), dtype=np.float32, external=[(str(raw_ext), 0, 32)])
    with pytest.raises(ValueError, match="external-storage dataset"):
        conv.convert_snapshot(ext_storage, bad_out, traj=0, timestep=0)
    assert not bad_out.exists()

    # Missing dataset, group instead of dataset, mismatched shape, bad n_trajectories, negative Z, f32 overflow
    def _mutate(name: str, fn: Any) -> Path:
        p = tmp_path / f"{name}.hdf5"
        _write_well_hdf5(p, n=4, n_traj=1, n_steps=2)
        with h5py.File(p, "r+") as f:
            fn(f)
        return p

    with pytest.raises(ValueError, match="Missing"):
        conv.convert_snapshot(_mutate("miss", lambda f: f.__delitem__("t1_fields/velocity")), bad_out, 0, 0)
    with pytest.raises(ValueError, match="not a dataset"):
        conv.convert_snapshot(
            _mutate("grp", lambda f: (f.__delitem__("t0_fields/pressure"), f.create_group("t0_fields/pressure"))),
            bad_out,
            0,
            0,
        )
    with pytest.raises(ValueError, match="shape"):
        conv.convert_snapshot(
            _mutate(
                "shape",
                lambda f: (
                    f.__delitem__("t0_fields/pressure"),
                    f.create_dataset("t0_fields/pressure", data=np.ones((1, 1, 4, 4, 4), dtype=np.float32)),
                ),
            ),
            bad_out,
            0,
            0,
        )
    with pytest.raises(ValueError, match="n_trajectories"):
        conv.convert_snapshot(_mutate("ntraj_b", lambda f: f.attrs.__setitem__("n_trajectories", True)), bad_out, 0, 0)
    with pytest.raises(ValueError, match="n_trajectories"):
        conv.convert_snapshot(_mutate("ntraj_f", lambda f: f.attrs.__setitem__("n_trajectories", 1.5)), bad_out, 0, 0)
    with pytest.raises(ValueError, match="non-negative"):
        conv.convert_snapshot(
            _mutate("neg_z", lambda f: f["scalars/Z"].__setitem__((), np.float32(-0.1))),
            bad_out,
            0,
            0,
        )
    with pytest.raises(ValueError, match="non-finite"):
        conv.convert_snapshot(
            _mutate("ovf_v", lambda f: f["t1_fields/velocity"].__setitem__((0, 0, 0, 0, 0, 0), np.float32(1.0e38))),
            bad_out,
            0,
            0,
        )
    with pytest.raises(ValueError, match="non-finite"):
        conv.convert_snapshot(
            _mutate("nan_t", lambda f: f["dimensions/time"].__setitem__(0, np.float32(np.nan))),
            bad_out,
            0,
            0,
        )

    # Zero density, zero Z, and zero temperature are allowed and floored safely; single-cell grid works
    single = tmp_path / "single.hdf5"
    _write_well_hdf5(single, n=1, n_traj=1, n_steps=1)
    with h5py.File(single, "r+") as f:
        f["t0_fields/density"][...] = 0.0
        f["t0_fields/temperature"][...] = -5.0
        f["scalars/Z"][()] = np.float32(0.0)
    single_out = tmp_path / "single_out"
    manifest = conv.convert_snapshot(single, single_out, traj=0, timestep=0)
    assert manifest["cgs1"]["num_cells"] == 1
    assert manifest["summary_stats"]["temp_k"]["min"] == pytest.approx(1.0)
    assert _no_tmp_files(single_out) == []

    # Atomic failure inside write_cgs1 cleans up .tmp and leaves no corrupt gas.cgs1
    fail_out = tmp_path / "fail_out"

    def _boom_write(out_stream: Any, _meta: dict, _arrays: dict) -> None:
        out_stream.write(b"partial")
        raise OSError("disk full")

    with monkeypatch.context() as mp:
        mp.setattr(conv._bridge, "write_cgs1", _boom_write)
        with pytest.raises(OSError, match="disk full"):
            conv.convert_snapshot(good, fail_out, traj=0, timestep=0)
    assert not (fail_out / "gas.cgs1").exists()
    assert _no_tmp_files(fail_out) == []


def test_well_cli_error_hygiene(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    pytest.importorskip("h5py")
    conv = _load("convert_the_well_ism")

    good = tmp_path / "good.hdf5"
    _write_well_hdf5(good, n=4, n_traj=1, n_steps=1)
    rc_bad = conv.main([str(good), str(tmp_path / "out"), "--traj", "99", "--timestep", "0"])
    assert rc_bad == 1
    err = capsys.readouterr().err
    assert "ERROR:" in err and "Traceback" not in err

    rc_ok = conv.main([str(good), str(tmp_path / "out_ok"), "--traj", "0", "--timestep", "0"])
    assert rc_ok == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["num_cells"] == 64


# ---------------------------------------------------------------------------
# 3. scripts/pack_hybrid_zoom.py
# ---------------------------------------------------------------------------


def test_phz_math_morton_bricks_and_quant_guards() -> None:
    phz = _load("pack_hybrid_zoom")

    # split_by_3
    assert phz.split_by_3(np.array([], dtype=np.uint32)).size == 0
    assert int(phz.split_by_3(np.array([0b101], dtype=np.uint32))[0]) == 0b1000001
    for bad in (np.array([1.5]), np.array([True])):
        with pytest.raises(ValueError):
            phz.split_by_3(bad)

    # morton_keys
    assert phz.morton_keys(np.empty((0, 3))).shape == (0,)
    for bad_pos in (
        np.zeros((2, 2)),
        np.zeros((3,)),
        np.array([[np.nan, 0.0, 0.0]]),
        np.array([[np.inf, 0.0, 0.0]]),
        np.array([[True, False, False]]),
    ):
        with pytest.raises(ValueError):
            phz.morton_keys(bad_pos)
    # Out-of-domain finite values clamp safely to 0 / max Morton code
    ext_keys = phz.morton_keys(np.array([[-1e5, -1e5, -1e5], [1e5, 1e5, 1e5]]))
    assert int(ext_keys[0]) == 0 and int(ext_keys[1]) == (1 << 63) - 1

    # octree_bricks
    assert phz.octree_bricks(np.array([], dtype=np.uint64), max_cells=4) == []
    # Duplicate keys exceed max_cells -> terminates cleanly at depth 21
    dup_bricks = phz.octree_bricks(np.full(10, 42, dtype=np.uint64), max_cells=2)
    assert dup_bricks == [(42, 0, 10)]
    for bad_keys, bad_max in (
        (np.array([0, 1], dtype=np.uint64), True),
        (np.array([0, 1], dtype=np.uint64), 0),
        (np.array([0, 1], dtype=np.uint64), 1.5),
        (np.array([[0, 1]], dtype=np.uint64), 2),
        (np.array([0.0, 1.0]), 2),
        (np.array([-1, 0], dtype=np.int64), 2),
        (np.array([5, 2], dtype=np.uint64), 2),
    ):
        with pytest.raises(ValueError):
            phz.octree_bricks(bad_keys, max_cells=bad_max)  # type: ignore[arg-type]

    # quant_log / dequant_log / quant_vel / dequant_vel
    assert phz.quant_log(np.array([]), 0.0, 1.0).size == 0
    assert phz.dequant_log(np.array([], dtype=np.uint16), 0.0, 1.0).size == 0
    assert phz.quant_vel(np.array([])).size == 0
    assert phz.dequant_vel(np.array([], dtype=np.uint16)).size == 0
    assert phz.quant_log(np.array([-5.0, 0.0, 1.0]), 0.0, 2.0).tolist() == [0, 0, 1]
    for bad_lo, bad_hi in (
        (True, 2.0),
        (0.0, True),
        (np.bool_(False), np.bool_(True)),
        (np.bool_(False), 1.0),
        (0.0, np.bool_(True)),
        (2.0, 2.0),
        (3.0, 2.0),
        (np.nan, 1.0),
        (0.0, np.inf),
    ):
        with pytest.raises(ValueError):
            phz.quant_log(np.array([1.0]), bad_lo, bad_hi)
        with pytest.raises(ValueError):
            phz.dequant_log(np.array([1], dtype=np.uint16), bad_lo, bad_hi)
    for bad_v in (np.array([np.nan]), np.array([np.inf]), np.array([True])):
        with pytest.raises(ValueError):
            phz.quant_log(bad_v, 0.0, 1.0)
        with pytest.raises(ValueError):
            phz.quant_vel(bad_v)
    for bad_q in (np.array([1.5]), np.array([True]), np.array([-1]), np.array([phz.QMAX + 1])):
        with pytest.raises(ValueError):
            phz.dequant_log(bad_q, 0.0, 1.0)
        with pytest.raises(ValueError):
            phz.dequant_vel(bad_q)


def test_phz_write_idx_sha_load_cells_and_atomic_pack(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    phz = _load("pack_hybrid_zoom")

    # write_idx validation + atomic cleanup
    idx_path = tmp_path / "gas.cgs-idx"
    good_brick = {"key": 0, "offset": 0, "count": 1, "bmin": [0.0, 0.0, 0.0], "bmax": [1.0, 1.0, 1.0]}
    with pytest.raises(ValueError):
        phz.write_idx("bad\x00.idx", [good_brick], 1, [0.0, 0.0, 0.0], [1.0, 1.0, 1.0])
    for args in (
        ([good_brick], True, [0, 0, 0], [1, 1, 1]),
        ([good_brick], -1, [0, 0, 0], [1, 1, 1]),
        ([good_brick], 1, [0, 0], [1, 1, 1]),
        ([good_brick], 1, [2, 0, 0], [1, 1, 1]),
        ([good_brick], 1, [np.nan, 0, 0], [1, 1, 1]),
        ([good_brick], 1, [0, 0, 0], [1e300, 1, 1]),
        ([{**good_brick, "bmin": [2.0, 0.0, 0.0]}], 1, [0, 0, 0], [1, 1, 1]),
        ([{**good_brick, "bmax": [1e300, 1.0, 1.0]}], 1, [0, 0, 0], [1, 1, 1]),
        ([{**good_brick, "count": -1}], 1, [0, 0, 0], [1, 1, 1]),
        ([{**good_brick, "key": True}], 1, [0, 0, 0], [1, 1, 1]),
    ):
        with pytest.raises(ValueError):
            phz.write_idx(str(idx_path), *args)  # type: ignore[arg-type]
    with monkeypatch.context() as mp:
        mp.setattr(phz.os, "replace", lambda _s, _d: (_ for _ in ()).throw(OSError("replace fail")))
        with pytest.raises(OSError, match="replace fail"):
            phz.write_idx(str(idx_path), [good_brick], 1, [0, 0, 0], [1, 1, 1])
    assert not idx_path.exists() and _no_tmp_files(tmp_path) == []

    # sha256 validation
    with pytest.raises(ValueError):
        phz.sha256("bad\x00.bin")
    with pytest.raises(ValueError, match="regular file"):
        phz.sha256(str(tmp_path))

    # load_cells valid + symlink escape + pickle/bool rejection
    cells_dir, vel_path = _write_cells_dir(phz, tmp_path, n=12)
    loaded = phz.load_cells(str(cells_dir), str(vel_path))
    assert loaded[0].shape == (12, 3)

    outside = tmp_path / "outside_h.npy"
    np.save(outside, np.ones(12))
    esc_dir, esc_vel = _write_cells_dir(phz, tmp_path / "esc", n=12)
    (esc_dir / "cells_h.npy").unlink()
    os.symlink(outside, esc_dir / "cells_h.npy")
    with pytest.raises(ValueError, match="escapes"):
        phz.load_cells(str(esc_dir), str(esc_vel))

    pkl_dir, pkl_vel = _write_cells_dir(phz, tmp_path / "pkl", n=4)
    np.save(pkl_dir / "cells_T.npy", np.array([{"x": 1}] * 4, dtype=object), allow_pickle=True)
    with pytest.raises(ValueError):
        phz.load_cells(str(pkl_dir), str(pkl_vel))

    bool_dir, bool_vel = _write_cells_dir(phz, tmp_path / "bool", n=4)
    np.save(bool_dir / "cells_T.npy", np.ones(4, dtype=bool))
    with pytest.raises(ValueError, match="real numeric"):
        phz.load_cells(str(bool_dir), str(bool_vel))

    # Passing an .npz file as --vel is rejected and its NpzFile handle is closed
    npz_vel = tmp_path / "vel.npz"
    np.savez(npz_vel, vel=np.zeros((12, 3)))
    opened_npz: list[Any] = []
    real_np_load = phz.np.load

    def _tracking_load(p: Any, **kw: Any) -> Any:
        res = real_np_load(p, **kw)
        if str(p).endswith(".npz"):
            opened_npz.append(res)
        return res

    with monkeypatch.context() as mp:
        mp.setattr(phz.np, "load", _tracking_load)
        with pytest.raises(ValueError, match="must be a .npy array"):
            phz.load_cells(str(cells_dir), str(npz_vel))
    assert len(opened_npz) == 1
    assert opened_npz[0].zip is None

    # synthetic_cells validation
    assert phz.synthetic_cells(0)[0].shape == (0, 3)
    for bad_n, bad_seed in ((-1, 7), (True, 7), (1.5, 7), (4, True), (4, 1.5)):
        with pytest.raises(ValueError):
            phz.synthetic_cells(bad_n, seed=bad_seed)  # type: ignore[arg-type]

    # pack validation: NaN metadata must fail BEFORE creating out dir or writing any files
    pos, h, m, vals, vel, vol = phz.synthetic_cells(16, seed=3)
    nan_out = tmp_path / "nan_meta_out"
    with pytest.raises(ValueError):
        phz.pack(pos, h, m, vals, vel, vol, out=str(nan_out), manifest={"galaxy": float("nan")}, source={})
    assert not nan_out.exists()

    for bad_manifest in ([], {"gas": []}, {"gas": {"fields": []}}, {"gas": {"fields": {"OVI": []}}}):
        with pytest.raises(ValueError):
            phz.pack(pos, h, m, vals, vel, vol, out=str(tmp_path / "bm"), manifest=bad_manifest, source={})  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        phz.pack(pos, h, m, [], vel, vol, out=str(tmp_path / "bv"), manifest=None, source={})  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        phz.pack(pos, h, m, vals, vel, vol, out="bad\x00out", manifest=None, source={})
    with pytest.raises(ValueError):
        phz.pack(pos, h, m, vals, vel, vol, out=str(tmp_path / "mb"), manifest=None, source={}, max_brick=True)  # type: ignore[arg-type]

    # pos + h overflow to float32 inf rejected cleanly
    big_pos = pos.copy()
    big_h = np.full(len(pos), 1.0e38)
    big_pos[0] = [3.0e38, 0.0, 0.0]
    big_vol = (4.0 * np.pi / 3.0) * (big_h / 2.0) ** 3 * phz.KPC_CM**3
    with pytest.raises(ValueError, match="overflowed float32"):
        phz.pack(big_pos, big_h, m, vals, vel, big_vol, out=str(tmp_path / "ovf_bh"), manifest=None, source={})

    # All-zero log field uses [0.0, 1.0] fallback and m == 0 is allowed
    zero_vals = dict(vals)
    zero_vals["OVI"] = np.zeros(len(pos))
    zero_out = tmp_path / "zero_out"
    meta = phz.pack(pos, h, np.zeros(len(pos)), zero_vals, vel, vol, out=str(zero_out), manifest=None, source={})
    ovi_meta = next(f for f in meta["fields"] if f["name"] == "OVI")
    assert (ovi_meta["lo"], ovi_meta["hi"]) == (0.0, 1.0)
    assert _no_tmp_files(zero_out) == []

    # Atomic failure leaves no stray .tmp files
    fail_out = tmp_path / "pack_fail"
    with monkeypatch.context() as mp:
        mp.setattr(phz.os, "replace", lambda _s, _d: (_ for _ in ()).throw(OSError("replace fail")))
        with pytest.raises(OSError, match="replace fail"):
            phz.pack(pos, h, m, vals, vel, vol, out=str(fail_out), manifest=None, source={})
    assert not (fail_out / "gas.cgsn").exists()
    assert _no_tmp_files(fail_out) == []

    # CLI error hygiene + valid synthetic smoke
    rc_bad = phz.main(["--synthetic", "8", "--out", "bad\x00out"])
    assert rc_bad == 1
    assert "ERROR:" in capsys.readouterr().err

    bad_man = tmp_path / "bad_man.json"
    bad_man.write_text('{"galaxy": NaN}', encoding="utf-8")
    rc_nan = phz.main(["--synthetic", "8", "--manifest", str(bad_man), "--out", str(tmp_path / "cli_nan")])
    assert rc_nan == 1
    assert not (tmp_path / "cli_nan").exists()
    assert "ERROR:" in capsys.readouterr().err

    cli_ok = tmp_path / "cli_ok"
    assert phz.main(["--synthetic", "32", "--max-brick", "8", "--out", str(cli_ok)]) == 0
    out_json = json.loads(capsys.readouterr().out)
    assert out_json["n_cells"] == 32
    raw_idx = (cli_ok / "gas.cgs-idx").read_bytes()
    assert raw_idx[:4] == b"CGSI"
    assert struct.unpack_from("<III", raw_idx, 4)[:2] == (1, 1)
