"""Offline unit and edge-case tests for cloudy_c23_fg20_grid, upload_hybrid_zoom_hf, and reproduce_paper_benchmarks."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import socket
import stat
import subprocess
import sys
import types
import warnings
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = SCRIPTS_DIR.parent


def _load(name: str, suffix: str = "r8_t5_k") -> Any:
    mod_name = f"{name}_{suffix}"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _block_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def _deny(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("unexpected network access in offline test")

    monkeypatch.setattr(socket, "create_connection", _deny)


class _FakeHttpError(Exception):
    def __init__(self, message: str, *, status_code: int | None = None, response_status: Any = None) -> None:
        super().__init__(message)
        if status_code is not None:
            self.status_code = status_code
        if response_status is not None:
            self.response = types.SimpleNamespace(status_code=response_status)


def _make_native_pack(pack_dir: Path, n_cells: int = 2, *, include_files_meta: bool = True) -> dict[str, Any]:
    pack_dir.mkdir(parents=True, exist_ok=True)
    cgsn = pack_dir / "gas.cgsn"
    idx = pack_dir / "gas.cgs-idx"
    cgsn.write_bytes(b"\x01" * (56 * n_cells))
    idx.write_bytes(b"CGSIDX\x00\x00")
    meta: dict[str, Any] = {
        "schema": "cgs-native-pack/1",
        "n_cells": n_cells,
    }
    if include_files_meta:
        meta["files"] = {
            "gas.cgsn": {
                "bytes": cgsn.stat().st_size,
                "sha256": hashlib.sha256(cgsn.read_bytes()).hexdigest(),
            },
            "gas.cgs-idx": {
                "bytes": idx.stat().st_size,
                "sha256": hashlib.sha256(idx.read_bytes()).hexdigest(),
            },
        }
    (pack_dir / "pack.json").write_text(json.dumps(meta), encoding="utf-8")
    return meta


def _make_valid_emissivity(g: Any) -> str:
    header = "#depth\t" + "\t".join(g.EMISSION_LABELS)
    vals = "1.0\t" + "\t".join(f"{1.0e-20 * (i + 1):.3e}" for i in range(len(g.EMISSION_LABELS)))
    return f"{header}\n{vals}\n"


# ---------------------------------------------------------------------------
# 1. cloudy_c23_fg20_grid.py
# ---------------------------------------------------------------------------


def test_cloudy_model_params_and_scalar_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    g = _load("cloudy_c23_fg20_grid")

    assert g.model_params(0) == (0.0, -7.0, -3.0, 3.0)
    assert g.model_params(np.int64(g.N_MODELS - 1)) == (3.0, 4.0, 1.0, 9.0)
    for bad_mid in (-1, g.N_MODELS, True, False, 1.5, "0"):
        with pytest.raises(ValueError, match="model id"):
            g.model_params(bad_mid)  # type: ignore[arg-type]

    freq = np.array([0.5, 1.0, 5.0])
    jnu = np.array([[1e-21], [5e-22], [1e-23]])
    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0]), freq, jnu))

    for bad_val in (float("nan"), float("inf"), float("-inf"), True, "0", np.complex128(1 + 0j)):
        with pytest.raises(ValueError):
            g.load_fg20(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            g.fg20_photoion_params(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            g.rahmati13_atten(np.array([-3.0]), bad_val, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            g.rahmati13_atten(np.array([-3.0]), 4.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            g.uvb_lines(bad_val, -3.0, 4.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            g.make_deck(0.0, -3.0, bad_val, 4.0)  # type: ignore[arg-type]


def test_cloudy_load_fg20_malformed_and_valid_tables(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    g = _load("cloudy_c23_fg20_grid")

    good_file = tmp_path / "fg20_good.dat"
    good_file.write_text("\n0.0 1.0\n\n0.5 1.0 2.0\n1.0 0.0 3.0\n", encoding="utf-8")
    monkeypatch.setattr(g, "FG20_FILE", good_file)
    monkeypatch.delitem(g._FG20_CACHE, "tab", raising=False)
    freq, jnu = g.load_fg20(0.1)
    np.testing.assert_allclose(freq, [0.5, 1.0])
    assert jnu[1] == g.HIGH_FREQ_JNU
    assert np.isfinite(jnu[0])

    bad_tables = [
        ("", "empty"),
        ("0.0 1.0\n", "empty"),
        ("0.0 nan\n1.0 1.0 2.0\n", "redshift header"),
        ("0.0 1.0\n1.0 1.0\n", "expected 3 columns"),
        ("0.0 1.0\n1.0 inf 2.0\n", "non-finite"),
        ("0.0 1.0\n0.0 1.0 2.0\n", "non-positive"),
    ]
    for content, msg in bad_tables:
        p = tmp_path / "fg20_bad.dat"
        p.write_text(content, encoding="utf-8")
        monkeypatch.setattr(g, "FG20_FILE", p)
        monkeypatch.delitem(g._FG20_CACHE, "tab", raising=False)
        with pytest.raises(ValueError, match=msg):
            g.load_fg20(0.0)

    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0]), np.array([1.0, 2.0]), np.array([[1.0, 2.0]])))
    with pytest.raises(ValueError, match="malformed"):
        g.load_fg20(0.0)

    # Finite j=1e308 must not overflow 4*pi*j with RuntimeWarning.
    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0]), np.array([1.0]), np.array([[1e308]])))
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        _, jnu_huge = g.load_fg20(0.0)
    assert np.isfinite(jnu_huge[0])

    # _atomic_write_bytes applies 0o666 & ~umask for new files and preserves existing file modes.
    perm_file = tmp_path / "perm_test.bin"
    old_umask = os.umask(0o022)
    try:
        g._atomic_write_bytes(perm_file, b"first")
        assert stat.S_IMODE(perm_file.stat().st_mode) == 0o644
        os.chmod(perm_file, 0o640)
        g._atomic_write_bytes(perm_file, b"second")
        assert stat.S_IMODE(perm_file.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)


def test_cloudy_cross_section_rahmati_and_uvb_edge_cases(monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    g = _load("cloudy_c23_fg20_grid")

    sigma = g.hi_cross_section(np.array([-5.0, 0.0, 13.5, 13.6, float("nan"), float("inf")]))
    assert sigma[0] == 0.0
    assert sigma[1] == 0.0
    assert sigma[2] == 0.0
    assert sigma[3] > 6e-18
    assert sigma[4] == 0.0
    assert sigma[5] == 0.0
    assert float(g.hi_cross_section(0.0)) == 0.0

    # Fewer than 2 frequency points above 1 Ryd returns (0.0, 0.0) and fg20-derived rejects it cleanly.
    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0]), np.array([0.5, 1.0]), np.array([[1.0], [1.0]])))
    assert g.fg20_photoion_params(0.0) == (0.0, 0.0)
    with pytest.raises(ValueError, match="invalid photoionization"):
        g.rahmati13_atten(np.array([-3.0]), 4.0, 0.0, shielding="fg20-derived")

    # Non-finite log_nh is rejected; extreme finite values return finite bounds without overflow.
    with pytest.raises(ValueError, match="finite"):
        g.rahmati13_atten(np.array([float("nan")]), 4.0, 0.0)
    with pytest.raises(ValueError, match="finite"):
        g.rahmati13_atten(np.array([float("inf")]), 4.0, 0.0)

    ext = g.rahmati13_atten(np.array([-500.0, -3.0, 500.0]), 4.0, 0.0)
    assert ext[0] == 1.0
    assert 0.0 < ext[1] <= 1.0
    assert ext[2] == 0.0
    assert 0.0 <= float(g.rahmati13_atten(-3.0, 400.0, 0.0)) <= 1.0

    # UVB lines clamp extreme attenuation so decks never contain inf/nan/np reprs.
    monkeypatch.setitem(
        g._FG20_CACHE,
        "tab",
        (np.array([0.0]), np.array([0.5, 1.0, 2.0]), np.array([[1e-21], [1e-21], [1e-22]])),
    )
    deck = g.make_deck(0.0, 500.0, 0.0, 4.0)
    assert "inf" not in deck.lower()
    assert "nan" not in deck.lower()
    assert "np." not in deck

    # Non-finite J_nu in cache is rejected.
    monkeypatch.setitem(
        g._FG20_CACHE,
        "tab",
        (np.array([0.0]), np.array([0.5, 1.0, 2.0]), np.array([[1e-21], [float("nan")], [1e-22]])),
    )
    with pytest.raises(ValueError, match="non-finite"):
        g.uvb_lines(0.0, -3.0, 4.0)


def test_cloudy_parsers_and_run_model_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    g = _load("cloudy_c23_fg20_grid")

    empty_ions = g.parse_ion_means("")
    assert empty_ions.shape == (len(g.ELEMENTS), g.MAX_STAGES)
    assert np.all(empty_ions == -30.0)

    crlf_ions = "Hydrogen   -1.000 -0.046 -30.000\r\n    # comment\r\nNotAnElement -1.0 -2.0\r\n"
    parsed = g.parse_ion_means(crlf_ions)
    np.testing.assert_allclose(parsed[0, :3], [-1.0, -0.046, -30.0], rtol=1e-6)

    huge_num = "Hydrogen " + ("9" * 400) + ".0\n"
    with pytest.raises(ValueError, match="non-finite"):
        g.parse_ion_means(huge_num)

    valid_em = _make_valid_emissivity(g).replace("e-20", "e -20")
    em_arr = g.parse_emissivity(valid_em)
    assert em_arr.shape == (len(g.EMISSION_LABELS),)
    assert np.all(np.isfinite(em_arr))

    for bad_em in ("", "#depth\tH 1\n", "#depth\tA\tB\n1.0\t2.0\n", "#depth\tA\n1.0\tnan\n"):
        with pytest.raises(ValueError):
            g.parse_emissivity(bad_em)

    with pytest.raises(KeyError, match="missing in emissivity"):
        g.parse_emissivity("#depth\tUNKNOWN 1.0A\n1.0\t1.0e-20\n")

    # run_model validation & cleanup on failure / timeout / success
    monkeypatch.setitem(
        g._FG20_CACHE,
        "tab",
        (np.array([0.0]), np.array([0.5, 1.0, 2.0]), np.array([[1e-21], [1e-21], [1e-22]])),
    )
    workdir = tmp_path / "work"
    workdir.mkdir()
    with pytest.raises(ValueError, match="model id"):
        g.run_model(-1, workdir)
    with pytest.raises(ValueError, match="unknown shielding mode"):
        g.run_model(0, workdir, shielding="bad")
    assert list(workdir.iterdir()) == []

    def _timeout(*_args: Any, **_kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired(cmd="cloudy", timeout=1800)

    monkeypatch.setattr(g.subprocess, "run", _timeout)
    with pytest.raises(subprocess.TimeoutExpired):
        g.run_model(0, workdir)
    assert list(workdir.iterdir()) == []

    def _fail_run(_cmd: Any, cwd: Path, **_kwargs: Any) -> Any:
        (cwd / "m.out").write_text("STOPPED early", encoding="utf-8")
        return types.SimpleNamespace(returncode=1)

    monkeypatch.setattr(g.subprocess, "run", _fail_run)
    with pytest.raises(RuntimeError, match="model 0 failed"):
        g.run_model(0, workdir)
    assert list(workdir.iterdir()) == []

    def _ok_run(_cmd: Any, cwd: Path, **_kwargs: Any) -> Any:
        (cwd / "m.out").write_text("Cloudy exited OK\n", encoding="utf-8")
        (cwd / "ion.txt").write_text("Hydrogen -1.000 -0.046 -30.000\n", encoding="utf-8")
        (cwd / "em.txt").write_text(_make_valid_emissivity(g), encoding="utf-8")
        return types.SimpleNamespace(returncode=0)

    monkeypatch.setattr(g.subprocess, "run", _ok_run)
    ions, em, dt = g.run_model(0, workdir)
    assert ions.shape == (len(g.ELEMENTS), g.MAX_STAGES)
    assert em.shape == (len(g.EMISSION_LABELS),)
    assert dt >= 0.0
    assert list(workdir.iterdir()) == []


def test_cloudy_cmd_run_gather_pack_and_cli_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    h5py = pytest.importorskip("h5py")
    _block_network(monkeypatch)
    g = _load("cloudy_c23_fg20_grid")

    out_dir = tmp_path / "shards"
    out_dir.mkdir()

    # cmd_run argument & shard validation
    for ns in (
        argparse.Namespace(out=str(out_dir), shard=0, nshards=0, ids=None, shielding=g.DEFAULT_SHIELDING),
        argparse.Namespace(out=str(out_dir), shard=-1, nshards=1, ids=None, shielding=g.DEFAULT_SHIELDING),
        argparse.Namespace(out=str(out_dir), shard=0, nshards=1, ids=[g.N_MODELS], shielding=g.DEFAULT_SHIELDING),
        argparse.Namespace(out=str(out_dir), shard=0, nshards=1, ids=[0], shielding="bad"),
    ):
        with pytest.raises(SystemExit):
            g.cmd_run(ns)

    # Corrupt shard file fails cleanly instead of silently discarding work.
    corrupt = out_dir / "shard_0000.npz"
    corrupt.write_bytes(b"not-a-zip")
    with pytest.raises(SystemExit, match="corrupt shard"):
        g.cmd_run(argparse.Namespace(out=str(out_dir), shard=0, nshards=1, ids=[0], shielding=g.DEFAULT_SHIELDING))
    corrupt.unlink()

    # Shard with inf values or missing keys rejected by _load_shard.
    bad_inf = out_dir / "shard_0000.npz"
    ions_inf = np.zeros((1, len(g.ELEMENTS), g.MAX_STAGES), dtype=np.float32)
    ions_inf[0, 0, 0] = np.inf
    np.savez_compressed(
        bad_inf,
        ids=np.array([0], dtype=np.int64),
        ions=ions_inf,
        em=np.zeros((1, len(g.EMISSION_LABELS)), dtype=np.float64),
        cpu=np.zeros(1, dtype=np.float32),
        trim=np.array(g.TRIM),
        shielding=np.array(g.DEFAULT_SHIELDING),
    )
    with pytest.raises(SystemExit, match="infinite"):
        g._load_shard(bad_inf)

    np.savez_compressed(bad_inf, ids=np.array([0], dtype=np.int64))
    with pytest.raises(SystemExit, match="missing key"):
        g._load_shard(bad_inf)

    np.savez_compressed(
        bad_inf,
        ids=np.array([0], dtype=np.int64),
        ions=np.full((1, len(g.ELEMENTS), g.MAX_STAGES), "bad", dtype="U4"),
        em=np.zeros((1, len(g.EMISSION_LABELS)), dtype=np.float64),
        cpu=np.zeros(1, dtype=np.float32),
        trim=np.array(g.TRIM),
        shielding=np.array(g.DEFAULT_SHIELDING),
    )
    with pytest.raises(SystemExit, match="real numeric dtype"):
        g._load_shard(bad_inf)

    np.savez_compressed(
        bad_inf,
        ids=np.array([g.N_MODELS], dtype=np.int64),
        ions=np.zeros((1, len(g.ELEMENTS), g.MAX_STAGES), dtype=np.float32),
        em=np.zeros((1, len(g.EMISSION_LABELS)), dtype=np.float64),
        cpu=np.zeros(1, dtype=np.float32),
        trim=np.array(g.TRIM),
        shielding=np.array(g.DEFAULT_SHIELDING),
    )
    with pytest.raises(SystemExit, match="out of range"):
        g._load_shard(bad_inf)
    bad_inf.unlink()

    # cmd_run records failures and cleans up .tmp.npz on os.replace failure.
    def _boom_run(_mid: int, _wd: Path) -> Any:
        raise RuntimeError("cloudy crash")

    monkeypatch.setattr(g, "run_model", _boom_run)
    g.cmd_run(argparse.Namespace(out=str(out_dir), shard=0, nshards=1, ids=[0], shielding=g.DEFAULT_SHIELDING))
    assert json.loads((out_dir / "shard_0000.failed.json").read_text(encoding="utf-8")) == [0]
    assert not (out_dir / "shard_0000.npz.tmp.npz").exists()

    with monkeypatch.context() as mp:
        def _fail_replace(_src: Any, _dst: Any) -> None:
            raise OSError("disk full")

        mp.setattr(g.os, "replace", _fail_replace)
        with pytest.raises(OSError, match="disk full"):
            g.cmd_run(argparse.Namespace(out=str(out_dir), shard=0, nshards=1, ids=[1], shielding=g.DEFAULT_SHIELDING))
    assert not (out_dir / "shard_0000.npz.tmp.npz").exists()

    # cmd_gather rejects invalid shielding, missing models, and succeeds with allow_missing=True.
    fake_exe = tmp_path / "cloudy.exe"
    fake_exe.write_bytes(b"fake")
    monkeypatch.setattr(g, "CLOUDY_EXE", fake_exe)
    with pytest.raises(SystemExit, match="unknown shielding mode"):
        g.cmd_gather(
            argparse.Namespace(out=str(out_dir), h5=str(tmp_path / "g.h5"), allow_missing=True, shielding="bad")
        )
    with pytest.raises(SystemExit, match="models missing"):
        g.cmd_gather(
            argparse.Namespace(
                out=str(out_dir), h5=str(tmp_path / "g.h5"), allow_missing=False, shielding=g.DEFAULT_SHIELDING
            )
        )
    h5_out = tmp_path / "gathered.h5"
    g.cmd_gather(
        argparse.Namespace(out=str(out_dir), h5=str(h5_out), allow_missing=True, shielding=g.DEFAULT_SHIELDING)
    )
    assert h5_out.is_file()

    # cmd_pack validation edge cases (Inf, missing dataset, bad Hydrogen shape, bad cpu_hours, bad shielding).
    bad_h5 = tmp_path / "bad.h5"
    with h5py.File(bad_h5, "w") as f:
        for el, nst in g.ELEMENTS.items():
            f.create_dataset(el, data=np.full((nst, 1, 1, 1, 2), -400.0, dtype=np.float32))
        f.attrs["cloudy_trim"] = g.TRIM
    pack_dir = tmp_path / "pack"
    g.cmd_pack(argparse.Namespace(h5=str(bad_h5), dest=str(pack_dir)))
    assert (pack_dir / "cloudy_ions_16_c23_fg20.bin").is_file()
    assert (pack_dir / "cloudy_ions_c23_fg20_meta.json").is_file()

    with h5py.File(bad_h5, "a") as f:
        f["Oxygen"][0, 0, 0, 0, 0] = np.inf
    with pytest.raises(SystemExit, match="non-finite"):
        g.cmd_pack(argparse.Namespace(h5=str(bad_h5), dest=str(pack_dir)))

    with h5py.File(bad_h5, "a") as f:
        f["Oxygen"][0, 0, 0, 0, 0] = -3.0
        f.attrs["cpu_hours"] = float("nan")
    with pytest.raises(SystemExit, match="cpu_hours"):
        g.cmd_pack(argparse.Namespace(h5=str(bad_h5), dest=str(pack_dir)))

    with h5py.File(bad_h5, "a") as f:
        f.attrs["cpu_hours"] = 1.0
        f.attrs["self_shielding"] = "unknown"
    with pytest.raises(SystemExit, match="self_shielding"):
        g.cmd_pack(argparse.Namespace(h5=str(bad_h5), dest=str(pack_dir)))

    missing_ds = tmp_path / "missing_ds.h5"
    with h5py.File(missing_ds, "w") as f:
        f.create_dataset("Hydrogen", data=np.full((3, 1, 1, 1, 2), -3.0, dtype=np.float32))
    with pytest.raises(SystemExit, match="missing HDF5 dataset"):
        g.cmd_pack(argparse.Namespace(h5=str(missing_ds), dest=str(pack_dir)))

    # main(argv) CLI check: non-finite --lognh exits cleanly without traceback.
    monkeypatch.setitem(
        g._FG20_CACHE,
        "tab",
        (np.array([0.0]), np.array([0.5, 1.0, 2.0]), np.array([[1e-21], [1e-21], [1e-22]])),
    )
    with pytest.raises(SystemExit, match="finite"):
        g.main(["deck", "--lognh", "nan"])


# ---------------------------------------------------------------------------
# 2. upload_hybrid_zoom_hf.py
# ---------------------------------------------------------------------------


def test_upload_hybrid_zoom_repo_and_pack_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    uh = _load("upload_hybrid_zoom_hf")

    assert uh._validate_repo("tanmay-starslab/tng50-sub488530-native") == "tng50-sub488530-native"
    assert uh._validate_repo("tanmay-starslab/ds._-1") == "ds._-1"
    for bad_repo in (
        "other/ds",
        "tanmay-starslab/",
        "tanmay-starslab/.",
        "tanmay-starslab/..",
        "tanmay-starslab/../evil",
        "tanmay-starslab/a/b",
        "tanmay-starslab/bad name",
        "tanmay-starslab/bad\nname",
        None,
    ):
        with pytest.raises(ValueError):
            uh._validate_repo(bad_repo)  # type: ignore[arg-type]

    pack = tmp_path / "pack_ok"
    _make_native_pack(pack, n_cells=2)
    rows = uh.check_pack(str(pack))
    assert [r["file"] for r in rows] == list(uh.FILES)
    assert rows[0]["bytes"] == 112

    # Pack without files manifest dict still works.
    pack_no_files = tmp_path / "pack_no_files"
    _make_native_pack(pack_no_files, n_cells=1, include_files_meta=False)
    assert uh.check_pack(str(pack_no_files))[0]["bytes"] == 56

    for bad_pack in ("", "bad\x00path", str(tmp_path / "does_not_exist"), 123):
        with pytest.raises(SystemExit):
            uh.check_pack(bad_pack)  # type: ignore[arg-type]

    # Symlink entry inside pack is rejected.
    outside = tmp_path / "outside.bin"
    outside.write_bytes(b"\x00" * 56)
    pack_sym = tmp_path / "pack_sym"
    _make_native_pack(pack_sym, n_cells=1)
    (pack_sym / "gas.cgsn").unlink()
    (pack_sym / "gas.cgsn").symlink_to(outside)
    with pytest.raises(SystemExit, match="symlink"):
        uh.check_pack(str(pack_sym))

    # Malformed / non-finite / mismatched pack.json variants.
    bad_cases = [
        ("{bad json", "invalid pack.json"),
        ("[]", "object"),
        ('{"schema":"cgs-native-pack/1","n_cells":NaN}', "non-finite"),
        ('{"schema":"wrong/1","n_cells":1}', "unexpected schema"),
        ('{"schema":"cgs-native-pack/1","n_cells":true}', "n_cells"),
        ('{"schema":"cgs-native-pack/1","n_cells":-1}', "n_cells"),
        ('{"schema":"cgs-native-pack/1","n_cells":1.0}', "n_cells"),
        ('{"schema":"cgs-native-pack/1","n_cells":1,"files":[]}', "files manifest"),
        ('{"schema":"cgs-native-pack/1","n_cells":1,"files":{"gas.cgsn":null}}', "entry"),
        ('{"schema":"cgs-native-pack/1","n_cells":1,"files":{"gas.cgsn":"bad"}}', "entry"),
        ('{"schema":"cgs-native-pack/1","n_cells":1,"files":{"gas.cgsn":1e309}}', "non-finite"),
        ('{"schema":"cgs-native-pack/1","n_cells":1,"files":{"gas.cgsn":{"bytes":true,"sha256":"a"}}}', "metadata"),
        (
            '{"schema":"cgs-native-pack/1","n_cells":1,"files":{"gas.cgsn":{"bytes":1,"sha256":"wrong"}}}',
            "does not match",
        ),
        ('{"schema":"cgs-native-pack/1","n_cells":2}', r"56 \* n_cells"),
        (f'{{"schema":"cgs-native-pack/1","n_cells":{10**100}}}', r"56 \* n_cells"),
    ]
    pack_bad = tmp_path / "pack_bad"
    _make_native_pack(pack_bad, n_cells=1)
    for raw, match in bad_cases:
        (pack_bad / "pack.json").write_text(raw, encoding="utf-8")
        with pytest.raises(SystemExit, match=match):
            uh.check_pack(str(pack_bad))

    (pack_bad / "pack.json").write_bytes(b"\xff\xfe")
    with pytest.raises(SystemExit, match="invalid pack.json"):
        uh.check_pack(str(pack_bad))


def test_upload_hybrid_zoom_redact_and_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    uh = _load("upload_hybrid_zoom_hf")

    monkeypatch.setenv("HF_TOKEN", "env_secret_token_xyz")
    monkeypatch.setenv("HUGGING_FACE_HUB_TOKEN", "hub_secret_9999")
    monkeypatch.setenv("HF_API_TOKEN", "api_secret_8888")
    redacted = uh._redact_secrets(
        "err env_secret_token_xyz hub_secret_9999 api_secret_8888 hf_InlineSecret12345 Bearer jwt.abc.def"
    )
    for secret in ("env_secret_token_xyz", "hub_secret_9999", "api_secret_8888", "hf_InlineSecret12345", "jwt.abc.def"):
        assert secret not in redacted
    assert "hf_***REDACTED***" in redacted
    assert "Bearer ***REDACTED***" in redacted

    assert uh._status_code(_FakeHttpError("x", status_code=429)) == 429
    assert uh._status_code(_FakeHttpError("x", response_status=503)) == 503
    assert uh._status_code(_FakeHttpError("x", response_status=True)) is None
    assert uh._is_http_429(_FakeHttpError("status 429"))
    assert uh._is_http_429(_FakeHttpError("HTTP/1.1 429 Too Many Requests"))
    assert not uh._is_http_429(_FakeHttpError("HTTP 404 Not Found"))
    assert not uh._is_http_429(_FakeHttpError("HTTP 403", status_code=403))

    for kwargs in (
        {"max_attempts": 0},
        {"max_attempts": True},
        {"base_sec": float("nan")},
        {"base_sec": -1.0},
        {"base_sec": True},
        {"max_wait_sec": float("inf")},
        {"max_wait_sec": -1.0},
        {"max_wait_sec": False},
    ):
        with pytest.raises(ValueError):
            uh._call_with_retry(lambda: 1, **kwargs)

    calls = {"n": 0}
    sleeps: list[float] = []

    def _flaky() -> str:
        calls["n"] += 1
        if calls["n"] < 3:
            raise _FakeHttpError("429 Too Many Requests", status_code=429)
        return "ok"

    assert uh._call_with_retry(_flaky, max_attempts=4, base_sec=10, max_wait_sec=15, sleep_fn=sleeps.append) == "ok"
    assert sleeps == [10, 15]

    overflow_sleeps: list[float] = []
    calls["n"] = 0
    assert (
        uh._call_with_retry(
            _flaky, max_attempts=3, base_sec=1e308, max_wait_sec=60, sleep_fn=overflow_sleeps.append
        )
        == "ok"
    )
    assert overflow_sleeps == [60, 60]

    # Non-429 error fails immediately without sleeping.
    sleeps.clear()
    with pytest.raises(_FakeHttpError, match="403"):
        uh._call_with_retry(
            lambda: (_ for _ in ()).throw(_FakeHttpError("403 forbidden", status_code=403)),
            sleep_fn=sleeps.append,
        )
    assert sleeps == []

    # Exhausting retries re-raises 429.
    sleeps.clear()
    with pytest.raises(_FakeHttpError, match="429"):
        uh._call_with_retry(
            lambda: (_ for _ in ()).throw(_FakeHttpError("429", status_code=429)),
            max_attempts=2,
            base_sec=5,
            sleep_fn=sleeps.append,
        )
    assert sleeps == [5]


def test_upload_hybrid_zoom_main_dry_run_and_mocked_hub(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _block_network(monkeypatch)
    uh = _load("upload_hybrid_zoom_hf")
    pack = tmp_path / "pack"
    _make_native_pack(pack, n_cells=2)

    # Dry run never touches huggingface_hub or network.
    assert uh.main([str(pack), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "dry run: would upload to datasets/tanmay-starslab/tng50-sub488530-native (private)" in out

    # Subprocess traversal rejected cleanly with no traceback.
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "upload_hybrid_zoom_hf.py"), str(pack), "--repo", "tanmay-starslab/../evil"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert proc.returncode != 0
    assert "repo must be under" in proc.stderr
    assert "Traceback" not in proc.stderr

    # Mock dataset_conformance + huggingface_hub.
    events: list[tuple[Any, ...]] = []
    state: dict[str, Any] = {
        "whoami_ret": {"name": "tanmay"},
        "whoami_exc": None,
        "create_exc": None,
        "upload_exc": None,
        "token_seen": "UNSET",
        "upload_tries": 0,
    }

    fake_dc = types.ModuleType("dataset_conformance")
    fake_dc.require_registered_repo = (  # type: ignore[attr-defined]
        lambda repo, skip: events.append(("reg", repo, skip))
    )
    monkeypatch.setitem(sys.modules, "dataset_conformance", fake_dc)

    class _FakeHfApi:
        def __init__(self, token: Any = None) -> None:
            state["token_seen"] = token
            events.append(("init", token))

        def whoami(self) -> Any:
            events.append(("whoami",))
            if state["whoami_exc"] is not None:
                raise state["whoami_exc"]
            return state["whoami_ret"]

        def create_repo(self, repo_id: str, *, repo_type: str, private: bool, exist_ok: bool) -> None:
            events.append(("create_repo", repo_id, repo_type, private, exist_ok))
            if state["create_exc"] is not None:
                raise state["create_exc"]

        def upload_folder(
            self, *, folder_path: str, repo_id: str, repo_type: str, allow_patterns: list[str], commit_message: str
        ) -> None:
            state["upload_tries"] += 1
            events.append(("upload_folder", folder_path, repo_id, repo_type, allow_patterns, commit_message))
            if callable(state["upload_exc"]):
                state["upload_exc"](state["upload_tries"])
            elif state["upload_exc"] is not None:
                raise state["upload_exc"]

    fake_hf = types.ModuleType("huggingface_hub")
    fake_hf.HfApi = _FakeHfApi  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hf)
    monkeypatch.setattr(uh.time, "sleep", lambda _s: None)

    # Empty HF_TOKEN="" becomes None so cached login isn't overridden.
    monkeypatch.setenv("HF_TOKEN", "")
    assert uh.main([str(pack), "--public"]) == 0
    assert state["token_seen"] is None
    assert ("create_repo", uh.DEFAULT_REPO, "dataset", False, True) in events
    assert any(e[0] == "upload_folder" and e[4] == list(uh.FILES) for e in events)
    assert "logged in as tanmay" in capsys.readouterr().out

    # Non-dict whoami prints unknown safely; transient 429 on upload_folder retries and succeeds.
    state["whoami_ret"] = None
    state["upload_tries"] = 0
    state["upload_exc"] = lambda n: (_ for _ in ()).throw(_FakeHttpError("429", status_code=429)) if n == 1 else None
    assert uh.main([str(pack), "--skip-conformance"]) == 0
    assert state["upload_tries"] == 2
    assert "logged in as unknown" in capsys.readouterr().out

    # Secret-bearing whoami failure redacts tokens.
    monkeypatch.setenv("HF_TOKEN", "super_secret_env_tok")
    state["whoami_exc"] = _FakeHttpError(
        "401 super_secret_env_tok hf_InlineSecretToken99 Bearer jwt.secret.tok", status_code=401
    )
    with pytest.raises(SystemExit) as exc:
        uh.main([str(pack)])
    msg = str(exc.value)
    for secret in ("super_secret_env_tok", "hf_InlineSecretToken99", "jwt.secret.tok"):
        assert secret not in msg
    assert "***REDACTED***" in msg

    # Secret-bearing upload_folder error returns 1 and redacts stderr.
    state["whoami_exc"] = None
    state["upload_exc"] = _FakeHttpError(
        "500 failed super_secret_env_tok hf_OtherSecret12345 Bearer other.jwt", status_code=500
    )
    assert uh.main([str(pack)]) == 1
    err = capsys.readouterr().err
    for secret in ("super_secret_env_tok", "hf_OtherSecret12345", "other.jwt"):
        assert secret not in err
    assert "***REDACTED***" in err

    # Missing huggingface_hub exits cleanly.
    monkeypatch.setitem(sys.modules, "huggingface_hub", None)
    with pytest.raises(SystemExit, match="pip install huggingface_hub"):
        uh.main([str(pack)])


# ---------------------------------------------------------------------------
# 3. reproduce_paper_benchmarks.py
# ---------------------------------------------------------------------------


def test_reproduce_paper_benchmarks_finite_atomic_and_cargo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    rpb = _load("reproduce_paper_benchmarks")

    with pytest.raises(ValueError, match="Non-finite JSON"):
        rpb._reject_non_finite_json("NaN")

    rpb._check_finite_json({"a": 1, "b": 2.5, "c": [True, "ok", None]}, "ok")
    for bad in ({"a": float("nan")}, {"a": [float("inf")]}, [{"x": float("-inf")}]):
        with pytest.raises(ValueError, match="non-finite"):
            rpb._check_finite_json(bad, "bad")

    out_file = tmp_path / "sub" / "out.txt"
    rpb._atomic_write_text(out_file, "hello")
    assert out_file.read_text(encoding="utf-8") == "hello"

    with monkeypatch.context() as mp:
        def _fail_replace(_src: Any, _dst: Any) -> None:
            raise OSError("replace failed")

        mp.setattr(rpb.os, "replace", _fail_replace)
        with pytest.raises(OSError, match="replace failed"):
            rpb._atomic_write_text(out_file, "new")
    assert out_file.read_text(encoding="utf-8") == "hello"
    assert [p.name for p in out_file.parent.iterdir() if p.name.endswith(".tmp")] == []

    # find_cargo handles RuntimeError from Path.home() when HOME is unset.
    monkeypatch.setattr(rpb.shutil, "which", lambda _name: None)
    monkeypatch.delenv("CARGO_HOME", raising=False)
    monkeypatch.setattr(rpb.Path, "home", classmethod(lambda _cls: (_ for _ in ()).throw(RuntimeError("no home"))))
    with pytest.raises(FileNotFoundError, match="cargo"):
        rpb.find_cargo()


def test_reproduce_paper_benchmarks_yaml_cff_bib_and_joss(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    rpb = _load("reproduce_paper_benchmarks")

    with pytest.raises(ValueError, match="NUL byte"):
        rpb.validate_yaml_lines("title: ok\x00\n", "bad.yml")
    with pytest.raises(ValueError, match="Duplicate top-level"):
        rpb.validate_yaml_lines("title: A\ntitle: B\n", "bad.yml")
    with pytest.raises(ValueError, match="Empty YAML key"):
        rpb.validate_yaml_lines(": value\n", "bad.yml")

    # Empty required scalar CFF key rejected.
    cff_text = (REPO_ROOT / "CITATION.cff").read_text(encoding="utf-8")
    empty_license_cff = tmp_path / "empty_license.cff"
    empty_license_cff.write_text(cff_text.replace("license: MIT", 'license: ""'), encoding="utf-8")
    with pytest.raises(ValueError, match="must not be empty"):
        rpb.validate_citation_cff(empty_license_cff)

    # BibTeX edge cases: escaped braces accepted, empty/NUL/unmatched rejected.
    bib_esc = tmp_path / "esc.bib"
    bib_esc.write_text(
        "@comment{ignore}\n@article{Esc2026,\n  title={Braces \\{ok\\} and \\{},\n}\n", encoding="utf-8"
    )
    entries = rpb.parse_bibtex_entries(bib_esc)
    assert list(entries.keys()) == ["Esc2026"]

    for name, content, match in (
        ("empty.bib", "", "No BibTeX entries"),
        ("nul.bib", "@article{A,\n  title={x\x00}\n}\n", "NUL byte"),
        ("dot.bib", "@article{A,\n  title={x\u00b7y}\n}\n", "middle-dot"),
        ("close.bib", "@article{A,\n  title={x}}\n}\n", "Unmatched closing brace"),
    ):
        p = tmp_path / name
        p.write_text(content, encoding="utf-8")
        with pytest.raises(ValueError, match=match):
            rpb.parse_bibtex_entries(p)

    # JOSS CRLF frontmatter succeeds; NUL / missing section / no citations rejected.
    crlf_md = tmp_path / "crlf.md"
    crlf_md.write_bytes(
        (
            "---\r\ntitle: T\r\ntags: [a]\r\nauthors:\r\n  - name: X\r\n"
            "affiliations:\r\n  - name: Y\r\n    index: 1\r\n"
            "date: 03 December 2026\r\nbibliography: paper.bib\r\n---\r\n"
            "# Summary\r\nSee @Esc2026.\r\n# Statement of Need\r\nBody.\r\n# References\r\n"
        ).encode("utf-8")
    )
    assert rpb.validate_joss_paper(crlf_md, bib_esc)["cited_count"] == 1

    nul_md = tmp_path / "nul.md"
    nul_md.write_text("bad\x00doc", encoding="utf-8")
    with pytest.raises(ValueError, match="NUL byte"):
        rpb.validate_joss_paper(nul_md, bib_esc)


def test_reproduce_paper_benchmarks_runner_schema_and_reports(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _block_network(monkeypatch)
    rpb = _load("reproduce_paper_benchmarks")

    for bad_timeout in (0, -5, True):
        with pytest.raises(ValueError, match="timeout_sec"):
            rpb.run_rust_benchmarks(timeout_sec=bad_timeout)

    monkeypatch.setattr(rpb, "find_cargo", lambda: "/usr/bin/cargo")
    seen_timeout: dict[str, Any] = {}

    def _timeout_run(*_args: Any, **kwargs: Any) -> Any:
        seen_timeout["val"] = kwargs.get("timeout")
        raise subprocess.TimeoutExpired(cmd="cargo", timeout=kwargs.get("timeout", 1))

    with mock.patch.object(rpb.subprocess, "run", side_effect=_timeout_run):
        with pytest.raises(RuntimeError, match="timed out after 42s"):
            rpb.run_rust_benchmarks(timeout_sec=42)
    assert seen_timeout["val"] == 42

    for bad_stdout, match in (
        ('PAPER_BENCHMARK_JSON:{"id":"b1","val":NaN}\n', "Malformed"),
        ('PAPER_BENCHMARK_JSON:{"id":"b1","val":1e309}\n', "Malformed"),
        ('PAPER_BENCHMARK_JSON:{"id":123}\n', "non-empty string"),
        ('PAPER_BENCHMARK_JSON:{"id":" "}\n', "non-empty string"),
        ('PAPER_BENCHMARK_JSON:{"id":"b1"}\nPAPER_BENCHMARK_JSON:{"id":"b1"}\n', "Duplicate benchmark id"),
    ):
        with mock.patch.object(
            rpb.subprocess, "run", return_value=types.SimpleNamespace(returncode=0, stdout=bad_stdout, stderr="")
        ):
            with pytest.raises(ValueError, match=match):
                rpb.run_rust_benchmarks()

    good = json.loads((REPO_ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
    for bad_summary, match in (
        ({**good, "all_passed": 1}, "boolean"),
        ({**good, "benchmark_count": True}, "benchmark_count"),
        ({**good, "passed_count": True}, "passed_count"),
        ({**good, "passed_count": good["benchmark_count"] + 1}, "passed_count"),
        ({**good, "extra": float("nan")}, "non-finite"),
        (
            {
                **good,
                "benchmark_count": 2,
                "passed_count": 2,
                "benchmarks": [good["benchmarks"][0], good["benchmarks"][0]],
            },
            "duplicate benchmark",
        ),
    ):
        with pytest.raises(ValueError, match=match):
            rpb.validate_summary_schema(bad_summary)

    with mock.patch.object(
        rpb.subprocess, "run", return_value=types.SimpleNamespace(stdout="not-a-sha\n")
    ) as mock_git:
        with pytest.raises(ValueError, match="invalid SHA"):
            rpb.git_sha()
    assert mock_git.call_args.kwargs.get("timeout") == 30

    # write_summary_reports calls git_sha once, forbids NaN, writes atomically.
    json_out = tmp_path / "summary.json"
    md_out = tmp_path / "summary.md"
    bench = [
        {"id": "b1", "name": "B1", "module": "cgs_core::a", "measured_value": "0", "tolerance": "<1", "status": "PASS"}
    ]
    cff_info = {"version": "0.9.4", "cff_version": "1.2.0", "license": "MIT", "valid": True}
    paper_info = {"cited_count": 1, "bib_entries_count": 1, "valid": True}
    sha_calls = {"n": 0}

    def _fake_sha() -> str:
        sha_calls["n"] += 1
        return "a" * 40

    monkeypatch.setattr(rpb, "SUMMARY_JSON_PATH", json_out)
    monkeypatch.setattr(rpb, "SUMMARY_MD_PATH", md_out)
    monkeypatch.setattr(rpb, "git_sha", _fake_sha)
    rpb.write_summary_reports(bench, cff_info, paper_info)
    assert sha_calls["n"] == 1
    written = json.loads(json_out.read_text(encoding="utf-8"))
    assert written["git_sha"] == "a" * 40
    assert "B1" in md_out.read_text(encoding="utf-8")

    # _atomic_write_text applies 0o666 & ~umask for new files and preserves existing file modes.
    perm_txt = tmp_path / "perm_test.txt"
    old_umask = os.umask(0o022)
    try:
        rpb._atomic_write_text(perm_txt, "first")
        assert stat.S_IMODE(perm_txt.stat().st_mode) == 0o644
        os.chmod(perm_txt, 0o640)
        rpb._atomic_write_text(perm_txt, "second")
        assert stat.S_IMODE(perm_txt.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    with pytest.raises(ValueError, match="non-finite"):
        rpb.write_summary_reports([{**bench[0], "measured_value": float("nan")}], cff_info, paper_info)

    # --verify-only rejects NaN inside summary JSON.
    nan_summary = tmp_path / "nan_summary.json"
    nan_summary.write_text(json.dumps({**good, "extra": 0}).replace(": 0}", ": NaN}"), encoding="utf-8")
    monkeypatch.setattr(rpb, "SUMMARY_JSON_PATH", nan_summary)
    with pytest.raises(ValueError, match="Non-finite JSON"):
        rpb.main(["--verify-only"])
