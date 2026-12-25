"""Offline edge-case tests for remaining Python CLI/helper scripts in scripts/."""

from __future__ import annotations

import importlib.util
import io
import json
import math
import struct
import subprocess
import sys
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")
PIL_Image = pytest.importorskip("PIL.Image")

SCRIPTS = Path(__file__).resolve().parent.parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_cli_edge_test", SCRIPTS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------------------
# 1. generate_icons.py
# ---------------------------------------------------------------------------


def test_generate_icons_hex_smoothstep_and_size_validation() -> None:
    gi = _load("generate_icons")
    np.testing.assert_allclose(gi._hex_to_rgb01("#0080ff"), [0.0, 128.0 / 255.0, 1.0], atol=1e-6)
    np.testing.assert_allclose(gi._hex_to_rgb01("ffffff"), [1.0, 1.0, 1.0], atol=1e-6)
    for bad in ("", "#abc", "#12345", "#12345678", "##112233", "#zzzzzz"):
        with pytest.raises(ValueError):
            gi._hex_to_rgb01(bad)

    xs = np.array([-1.0, 0.0, 0.5, 1.0, 2.0], dtype=np.float32)
    np.testing.assert_allclose(gi._smoothstep(0.0, 1.0, xs), [0.0, 0.0, 0.5, 1.0, 1.0], atol=1e-6)
    with pytest.raises(ValueError, match="smoothstep"):
        gi._smoothstep(0.5, 0.5, xs)
    with pytest.raises(ValueError, match="smoothstep"):
        gi._smoothstep(math.nan, 1.0, xs)

    for bad_size in (0, -16):
        with pytest.raises(ValueError, match="positive"):
            gi.render_master_icon(bad_size)

    img = gi.render_master_icon(32)
    assert img.size == (32, 32)
    assert img.mode == "RGBA"


def test_generate_icons_icns_roundtrip_and_corrupt_inputs(tmp_path: Path) -> None:
    gi = _load("generate_icons")
    master = PIL_Image.new("RGBA", (64, 64), (20, 40, 80, 255))
    valid_icns = tmp_path / "valid.icns"
    gi.write_icns(master, valid_icns)
    chunks = gi.verify_icns(valid_icns)
    assert [c[0] for c in chunks] == ["ic07", "ic08", "ic09", "ic10"]

    png_magic = b"\x89PNG\r\n\x1a\n" + b"\x00" * 4
    corrupt_cases = {
        "empty.icns": b"",
        "short_header.icns": b"icn",
        "bad_magic.icns": struct.pack(">4sI", b"NOPE", 8),
        "length_mismatch.icns": struct.pack(">4sI", b"icns", 99),
        "truncated_chunk_hdr.icns": struct.pack(">4sI", b"icns", 12) + b"ic07",
        "zero_chunk_len.icns": struct.pack(">4sI", b"icns", 16) + struct.pack(">4sI", b"ic07", 0),
        "tiny_chunk_len.icns": struct.pack(">4sI", b"icns", 16) + struct.pack(">4sI", b"ic07", 4),
        "truncated_chunk_body.icns": struct.pack(">4sI", b"icns", 16) + struct.pack(">4sI", b"ic07", 20),
        "non_png_chunk.icns": struct.pack(">4sI", b"icns", 20) + struct.pack(">4sI", b"ic07", 12) + b"XXXX",
        "valid_len_bad_png.icns": (
            struct.pack(">4sI", b"icns", 8 + 8 + len(png_magic))
            + struct.pack(">4sI", b"ic07", 8 + len(png_magic))
            + b"NOT_PNG_DATA"
        ),
    }
    for name, payload in corrupt_cases.items():
        bad = tmp_path / name
        bad.write_bytes(payload)
        with pytest.raises(ValueError):
            gi.verify_icns(bad)


def test_generate_icons_resolve_and_main_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    gi = _load("generate_icons")
    missing = tmp_path / "does_not_exist.png"
    with pytest.raises(FileNotFoundError):
        gi.resolve_master_icon(missing, legacy_procedural=False)
    # Directory path must also be rejected as missing source file.
    with pytest.raises(FileNotFoundError):
        gi.resolve_master_icon(tmp_path, legacy_procedural=False)

    src_png = tmp_path / "src.png"
    PIL_Image.new("RGB", (64, 64), (10, 100, 200)).save(src_png, format="PNG")
    loaded = gi.resolve_master_icon(src_png, legacy_procedural=False)
    assert loaded.mode == "RGBA" and loaded.size == (64, 64)

    monkeypatch.setattr(gi, "HALOSIGHT_SOURCE_CANDIDATES", ())
    monkeypatch.setattr(gi, "SUPERSAMPLE", 32)
    fallback = gi.resolve_master_icon(None, legacy_procedural=False)
    assert fallback.mode == "RGBA" and fallback.size == (32, 32)

    out_dir = tmp_path / "icons"
    monkeypatch.setattr(gi, "ICONS_DIR", out_dir)
    monkeypatch.setattr(gi, "REPO_ROOT", tmp_path)
    gi.main(["--source", str(src_png)])
    for fname in ("icon.png", "32x32.png", "128x128.png", "128x128@2x.png", "icon.ico", "icon.icns"):
        assert (out_dir / fname).is_file()
    assert [c[0] for c in gi.verify_icns(out_dir / "icon.icns")] == ["ic07", "ic08", "ic09", "ic10"]

    with pytest.raises(SystemExit) as exc:
        gi.main(["--unknown-flag"])
    assert exc.value.code == 2


# ---------------------------------------------------------------------------
# 2. benchmark_salsa_accuracy.py
# ---------------------------------------------------------------------------


def test_salsa_ion_table_interp_accuracy_and_guards() -> None:
    bsa = _load("benchmark_salsa_accuracy")
    z_grid = np.array([0.0, 1.0, 3.0])
    nh_vals = np.linspace(-7.0, 4.0, 3)
    met_vals = np.linspace(-3.0, 1.0, 2)
    t_vals = np.linspace(3.0, 9.0, 4)
    zz, nnh, mm, tt = np.meshgrid(z_grid, nh_vals, met_vals, t_vals, indexing="ij")
    # Parabolas in ln(1 + z) and log T and a line in log Z are reproduced exactly; so is one in
    # log nH on a redshift node (between nodes the density follows the background). log f stays below 0.
    grid = 2.0 * np.log1p(zz) ** 2 + 5.0 * mm + 0.7 * tt**2 - 100.0

    q_z = np.array([0.5, 2.0, -1.0, 10.0])
    q_nh = np.array([-1.5, 0.0, -9.0, 8.0])
    q_m = np.array([-1.0, 0.5, -5.0, 5.0])
    q_t = np.array([4.5, 7.5, 0.0, 12.0])
    got = bsa.interp_ion_table(grid, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    want = (
        2.0 * np.log1p(np.clip(q_z, 0.0, 3.0)) ** 2
        + 5.0 * np.clip(q_m, -3.0, 1.0)
        + 0.7 * np.clip(q_t, 3.0, 9.0) ** 2
        - 100.0
    )
    np.testing.assert_allclose(got, want, atol=1e-12)
    node = np.array([1.0, 0.0, 3.0, 3.0])
    got = bsa.interp_ion_table(0.3 * nnh**2 - 100.0, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, node, q_nh, q_m, q_t)
    np.testing.assert_allclose(got, 0.3 * np.clip(q_nh, -7.0, 4.0) ** 2 - 100.0, atol=1e-12)

    empty = np.array([], dtype=np.float64)
    assert bsa.interp_ion_table(grid, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, empty, empty, empty, empty).size == 0

    with pytest.raises(ValueError, match="4D grid"):
        bsa.interp_ion_table(grid[0], z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="4D grid"):
        bsa.interp_ion_table(np.zeros((1, 2, 2, 2)), np.array([0.0]), -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="z_grid must be 1D"):
        bsa.interp_ion_table(grid, np.array([0.0, 1.0]), -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="strictly increasing"):
        bsa.interp_ion_table(grid, np.array([0.0, 1.0, 1.0]), -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="log_nH"):
        bsa.interp_ion_table(grid, z_grid, 1.0, 1.0, -3.0, 1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="log_Z"):
        bsa.interp_ion_table(grid, z_grid, -7.0, 4.0, 2.0, -1.0, 3.0, 9.0, q_z, q_nh, q_m, q_t)
    with pytest.raises(ValueError, match="log_T"):
        bsa.interp_ion_table(grid, z_grid, -7.0, 4.0, -3.0, 1.0, math.nan, 9.0, q_z, q_nh, q_m, q_t)


def _write_synthetic_salsa_inputs(tmp_path: Path, *, n_cells: int = 16, n_los: list[float] | None = None, end_kpc: list[float] | None = None):
    cutout = tmp_path / "cutout.hdf5"
    with h5py.File(cutout, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Redshift"] = 0.0
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Density", data=np.full(n_cells, 1e-4, dtype=np.float64))
        pt0.create_dataset("InternalEnergy", data=np.full(n_cells, 1e3, dtype=np.float64))
        pt0.create_dataset("ElectronAbundance", data=np.full(n_cells, 1.15, dtype=np.float64))
        pt0.create_dataset("GFM_Metallicity", data=np.full(n_cells, 0.0127, dtype=np.float64))
        pt0.create_dataset("Coordinates", data=np.zeros((max(n_cells, 1), 3), dtype=np.float64))

    grid_h5 = tmp_path / "grid_ions.hdf5"
    with h5py.File(grid_h5, "w") as hf:
        hf.attrs["redshift"] = np.array([0.0, 3.0])
        hf.attrs["dens"] = np.array([-7.0, 4.0])
        hf.attrs["metal"] = np.array([-3.0, 1.0])
        hf.attrs["temp"] = np.array([3.0, 9.0])
        hf.create_dataset("Hydrogen", data=np.full((1, 2, 2, 2, 2), -1.0, dtype=np.float64))

    lut_bin = tmp_path / "lut.bin"
    lut_arr = np.full((1, 2, 2, 2, 2), 233, dtype=np.uint8)
    lut_bin.write_bytes(lut_arr.tobytes())
    lut_meta = tmp_path / "lut_meta.json"
    lut_meta.write_text(
        json.dumps(
            {
                "ions": ["HI"],
                "shape": [1, 2, 2, 2, 2],
                "logf_min": -12.0,
                "logf_max": 0.0,
                "redshifts": [0.0, 3.0],
            }
        ),
        encoding="utf-8",
    )

    sl_npz = tmp_path / "sightline.npz"
    geom = {
        "start_kpc": [0.0, 0.0, -50.0],
        "end_kpc": end_kpc if end_kpc is not None else [0.0, 0.0, 50.0],
        "n_los": n_los if n_los is not None else [0.0, 0.0, 1.0],
        "b_kpc": 10.0,
    }
    np.savez(sl_npz, geom=json.dumps(geom), logN_HI=np.array(14.5))
    return cutout, grid_h5, lut_bin, lut_meta, sl_npz


def test_salsa_benchmarks_offline_and_edge_cases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    bsa = _load("benchmark_salsa_accuracy")
    monkeypatch.setattr(bsa, "TNG50_CUTOUT", None)
    monkeypatch.setattr(bsa, "GRID_IONS_HDF5", None)
    monkeypatch.setattr(bsa, "THOR_SIGHTLINE", None)

    with pytest.raises(ValueError, match="tng50_cutout"):
        bsa.benchmark_cloudy_lut_vs_hdf5()
    with pytest.raises(ValueError, match="tng50_cutout"):
        bsa.benchmark_salsa_vs_fixed_and_thor()

    cutout, grid_h5, lut_bin, lut_meta, sl_npz = _write_synthetic_salsa_inputs(tmp_path)
    monkeypatch.setattr(bsa, "LUT_BIN", lut_bin)
    monkeypatch.setattr(bsa, "LUT_META", lut_meta)

    lut_res = bsa.benchmark_cloudy_lut_vs_hdf5(tng50_cutout=cutout, grid_ions_hdf5=grid_h5)
    assert "HI" in lut_res and math.isfinite(lut_res["HI"]["median_dlogf_z0"])

    # Empty Density dataset and empty ions list fail cleanly.
    empty_cutout = tmp_path / "empty.hdf5"
    with h5py.File(empty_cutout, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Redshift"] = 0.0
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Density", data=np.array([], dtype=np.float64))
    with pytest.raises(ValueError, match="Empty PartType0/Density"):
        bsa.benchmark_cloudy_lut_vs_hdf5(tng50_cutout=empty_cutout, grid_ions_hdf5=grid_h5)

    empty_meta = tmp_path / "empty_meta.json"
    empty_meta.write_text(json.dumps({"ions": [], "shape": [0, 2, 2, 2, 2], "logf_min": -12.0, "logf_max": 0.0, "redshifts": [0.0, 3.0]}), encoding="utf-8")
    monkeypatch.setattr(bsa, "LUT_META", empty_meta)
    with pytest.raises(ValueError, match="no ions"):
        bsa.benchmark_cloudy_lut_vs_hdf5(tng50_cutout=cutout, grid_ions_hdf5=grid_h5)
    monkeypatch.setattr(bsa, "LUT_META", lut_meta)

    # run_cgs_raycast validation and malformed JSON handling
    origin = np.zeros(3)
    direction = np.array([0.0, 0.0, 1.0])
    with pytest.raises(ValueError, match="3-element"):
        bsa.run_cgs_raycast(np.zeros(2), direction, 10.0, None, tng50_cutout=cutout)
    with pytest.raises(ValueError, match="length"):
        bsa.run_cgs_raycast(origin, direction, 0.0, None, tng50_cutout=cutout)
    with pytest.raises(ValueError, match="step_kpc"):
        bsa.run_cgs_raycast(origin, direction, 10.0, -1.0, tng50_cutout=cutout)

    with mock.patch.object(bsa.subprocess, "run", return_value=SimpleNamespace(stdout="{bad json")):
        with pytest.raises(ValueError):
            bsa.run_cgs_raycast(origin, direction, 10.0, None, tng50_cutout=cutout)
    with mock.patch.object(bsa.subprocess, "run", return_value=SimpleNamespace(stdout="[]")):
        with pytest.raises(ValueError, match="JSON object"):
            bsa.run_cgs_raycast(origin, direction, 10.0, None, tng50_cutout=cutout)

    seen_cmds: list[list[str]] = []

    def _fake_raycast(orig, direc, length, step_kpc, **kw):
        seen_cmds.append([str(step_kpc)])
        return {
            "raycast_ms": 1.5,
            "num_segments": 100,
            "total_dl_kpc": length,
            "total_nh_cm2": 1e20,
            "column_densities_cm2": [10.0**14.5],
        }

    with mock.patch.object(bsa, "run_cgs_raycast", side_effect=_fake_raycast):
        salsa_res = bsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=cutout, thor_sightline=sl_npz)
    assert len(seen_cmds) == 3
    assert salsa_res["med_dlogN_thor"] == pytest.approx(0.0, abs=1e-9)

    zero_dir_dir = tmp_path / "zero_dir"
    zero_dir_dir.mkdir()
    _, _, _, _, bad_dir_sl = _write_synthetic_salsa_inputs(zero_dir_dir, n_los=[0.0, 0.0, 0.0])
    with pytest.raises(ValueError, match="n_los"):
        bsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=cutout, thor_sightline=bad_dir_sl)

    zero_len_dir = tmp_path / "zero_len"
    zero_len_dir.mkdir()
    _, _, _, _, bad_len_sl = _write_synthetic_salsa_inputs(zero_len_dir, end_kpc=[0.0, 0.0, -50.0])
    with pytest.raises(ValueError, match="length"):
        bsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=cutout, thor_sightline=bad_len_sl)

    # CLI rejects directories and missing files cleanly with exit code 1, bad flag with exit code 2.
    assert bsa.main(["--cgs-bin", str(tmp_path), "--tng50-cutout", str(cutout), "--thor-sightline", str(sl_npz), "--grid-ions-hdf5", str(grid_h5)]) == 1
    assert "Missing required file" in capsys.readouterr().err
    with pytest.raises(SystemExit) as exc:
        bsa.main(["--no-such-flag"])
    assert exc.value.code == 2


# ---------------------------------------------------------------------------
# 3. compare_cloudy_c23_fg20_tables.py
# ---------------------------------------------------------------------------


def _write_c23_dir(d: Path, main_arr: np.ndarray, extra_arr: np.ndarray, ions_a=None, ions_b=None) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    (d / "cloudy_ions_16_c23_fg20.bin").write_bytes(main_arr.tobytes())
    (d / "cloudy_ions_extra_c23_fg20.bin").write_bytes(extra_arr.tobytes())
    meta = {
        "shape": list(main_arr.shape),
        "ions": ions_a if ions_a is not None else [f"A{i}" for i in range(main_arr.shape[0])],
        "extra": {
            "shape": list(extra_arr.shape),
            "ions": ions_b if ions_b is not None else [f"B{i}" for i in range(extra_arr.shape[0])],
        },
    }
    (d / "cloudy_ions_c23_fg20_meta.json").write_text(json.dumps(meta), encoding="utf-8")
    return d


def test_compare_cloudy_all_floor_empty_and_json_output(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cc = _load("compare_cloudy_c23_fg20_tables")
    old_floor = _write_c23_dir(tmp_path / "old_floor", np.zeros((1, 16), np.uint8), np.zeros((1, 16), np.uint8))
    new_floor = _write_c23_dir(tmp_path / "new_floor", np.full((1, 16), 50, np.uint8), np.zeros((1, 16), np.uint8))
    out_json = tmp_path / "report.json"
    assert cc.main([str(old_floor), str(new_floor), "--json", str(out_json)]) == 0
    assert "VERDICT: CLEAN" in capsys.readouterr().out
    report = json.loads(out_json.read_text(encoding="utf-8"))
    assert report["clean"] is True
    assert report["ions"][0]["live_cells"] == 0
    assert report["ions"][0]["median"] == 0.0
    assert report["ions"][0]["floor_now_live"] == 16

    old_empty = _write_c23_dir(tmp_path / "old_empty", np.empty((1, 0), np.uint8), np.empty((1, 0), np.uint8))
    new_empty = _write_c23_dir(tmp_path / "new_empty", np.empty((1, 0), np.uint8), np.empty((1, 0), np.uint8))
    assert cc.main([str(old_empty), str(new_empty)]) == 0
    assert "VERDICT: CLEAN" in capsys.readouterr().out


def test_compare_cloudy_invalid_inputs_return_1_without_assert(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cc = _load("compare_cloudy_c23_fg20_tables")
    base_dir = _write_c23_dir(tmp_path / "base", np.full((1, 8), 10, np.uint8), np.full((1, 8), 20, np.uint8))
    diff_names = _write_c23_dir(tmp_path / "diff_names", np.full((1, 8), 10, np.uint8), np.full((1, 8), 20, np.uint8), ions_a=["X"])
    diff_shape = _write_c23_dir(tmp_path / "diff_shape", np.full((1, 4), 10, np.uint8), np.full((1, 8), 20, np.uint8))

    bad_json = tmp_path / "bad_json"
    bad_json.mkdir()
    (bad_json / "cloudy_ions_c23_fg20_meta.json").write_text("{not-json", encoding="utf-8")

    bad_schema = tmp_path / "bad_schema"
    bad_schema.mkdir()
    (bad_schema / "cloudy_ions_c23_fg20_meta.json").write_text("[]", encoding="utf-8")

    bad_bin = _write_c23_dir(tmp_path / "bad_bin", np.full((1, 8), 10, np.uint8), np.full((1, 8), 20, np.uint8))
    (bad_bin / "cloudy_ions_16_c23_fg20.bin").write_bytes(b"\x01\x02")

    bad_ion_len = _write_c23_dir(tmp_path / "bad_ion_len", np.full((1, 8), 10, np.uint8), np.full((1, 8), 20, np.uint8), ions_a=["A", "B"])

    a_file = tmp_path / "not_a_dir"
    a_file.write_text("hi", encoding="utf-8")

    for bad_dir in (tmp_path / "missing", a_file, bad_json, bad_schema, bad_bin, bad_ion_len, diff_names, diff_shape):
        assert cc.main([str(base_dir), str(bad_dir)]) == 1
        assert "ERROR:" in capsys.readouterr().err

    # Also verify python -O still catches mismatch (no reliance on assert).
    proc = subprocess.run(
        [sys.executable, "-O", str(SCRIPTS / "compare_cloudy_c23_fg20_tables.py"), str(base_dir), str(diff_names)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 1
    assert "ERROR:" in proc.stderr


# ---------------------------------------------------------------------------
# 4. gen_toolkit_matrix.py
# ---------------------------------------------------------------------------


def test_gen_toolkit_matrix_helpers_and_fetch_errors() -> None:
    gtm = _load("gen_toolkit_matrix")
    assert gtm.is_upstream(None) is False
    assert gtm.is_upstream("") is False
    assert gtm.is_upstream("builtin") is False
    assert gtm.is_upstream("upstream_yt") is True
    assert gtm.is_upstream("EXTERNAL_cli") is True

    empty_md = gtm.render(
        {"toolkits": []},
        {"date": "2026-12-21", "host": "ci", "server_version": "0.9.4", "envs_installed": [], "toolkits": {}},
    )
    assert "| Canonical toolkits | 0 |" in empty_md

    with pytest.raises(ValueError, match="snapshot"):
        gtm.render([], {"toolkits": {}})
    with pytest.raises(ValueError, match="measured"):
        gtm.render({"toolkits": []}, {"toolkits": []})

    class _Resp:
        def __init__(self, body: bytes, status: int = 200):
            self._body = body
            self.status = status

        def read(self) -> bytes:
            return self._body

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

    class _FakeOpener:
        def __init__(self, *, return_value=None, side_effect=None):
            self._return_value = return_value
            self._side_effect = side_effect

        def open(self, *_args, **_kwargs):
            if self._side_effect is not None:
                raise self._side_effect
            return self._return_value

    with mock.patch.object(gtm.urllib.request, "build_opener", return_value=_FakeOpener(return_value=_Resp(b"{not-json"))):
        with pytest.raises(ValueError, match="Malformed JSON"):
            gtm.fetch("http://127.0.0.1:1/bad")

    err_500_json = urllib.error.HTTPError("http://x", 500, "err", {}, io.BytesIO(b'{"error":"boom"}'))
    with mock.patch.object(gtm.urllib.request, "build_opener", return_value=_FakeOpener(side_effect=err_500_json)):
        assert gtm.fetch("http://127.0.0.1:1/fail") == (500, {"error": "boom"})

    err_500_text = urllib.error.HTTPError("http://x", 500, "err", {}, io.BytesIO(b"plain text"))
    with mock.patch.object(gtm.urllib.request, "build_opener", return_value=_FakeOpener(side_effect=err_500_text)):
        assert gtm.fetch("http://127.0.0.1:1/fail") == (500, {})


def test_gen_toolkit_matrix_main_no_clobber_and_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    gtm = _load("gen_toolkit_matrix")
    snap_path = tmp_path / "snap.json"
    meas_path = tmp_path / "meas.json"
    out_path = tmp_path / "STATUS.md"
    monkeypatch.setattr(gtm, "SNAP", snap_path)
    monkeypatch.setattr(gtm, "MEAS", meas_path)
    monkeypatch.setattr(gtm, "OUT", out_path)

    orig_snap = json.dumps(
        {
            "toolkits": [
                {
                    "slug": "yt",
                    "module": "yt",
                    "env_group": "core",
                    "upstream_importable": True,
                    "upstream_version": "4.4",
                    "default_engine": "upstream",
                }
            ]
        }
    )
    orig_meas = json.dumps(
        {
            "date": "2026-12-21",
            "host": "local",
            "server_version": "0.9.4",
            "envs_installed": ["core"],
            "toolkits": {"yt": {"default": "upstream_yt", "requested": "upstream_yt"}},
        }
    )
    snap_path.write_text(orig_snap, encoding="utf-8")
    meas_path.write_text(orig_meas, encoding="utf-8")

    # --check fails when OUT is missing, succeeds after --write, fails on drift.
    assert gtm.main(["--check"]) == 1
    assert gtm.main(["--write"]) == 0
    assert gtm.main(["--check"]) == 0
    out_path.write_text("stale\n", encoding="utf-8")
    assert gtm.main(["--check"]) == 1

    # Failed --snapshot HTTP or schema error must NOT overwrite SNAP.
    with mock.patch.object(gtm, "fetch", return_value=(500, {})):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap

    with mock.patch.object(gtm, "fetch", side_effect=urllib.error.URLError("refused")):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap

    # Failed --measure /api/health or warm re-read does not clobber MEAS.
    with mock.patch.object(gtm, "fetch", side_effect=[(200, json.loads(orig_snap)), (503, {})]):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    assert meas_path.read_text(encoding="utf-8") == orig_meas

    # Valid --snapshot --measure uses second pass results.
    warm_snap = json.loads(orig_snap)
    warm_snap["toolkits"][0]["upstream_version"] = "4.5"
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[
            (200, json.loads(orig_snap)),
            (200, {"version": "1.0.0"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "upstream_yt"}),
            (500, {}),
            (200, warm_snap),
        ],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure", "--date", "d", "--host", "h", "--envs", "a,b", "--write"]) == 0
    saved_meas = json.loads(meas_path.read_text(encoding="utf-8"))
    assert saved_meas["toolkits"]["yt"] == {"default": "upstream_yt", "requested": "HTTP 500"}
    assert "4.5" in out_path.read_text(encoding="utf-8")

    # Malformed SNAP JSON fails cleanly.
    snap_path.write_text("{broken", encoding="utf-8")
    assert gtm.main(["--check"]) == 1
    assert "ERROR:" in capsys.readouterr().err

    with pytest.raises(SystemExit) as exc:
        gtm.main(["--invalid-flag"])
    assert exc.value.code == 2


# ---------------------------------------------------------------------------
# 5. ci_gate.py
# ---------------------------------------------------------------------------


def test_ci_gate_malformed_inputs_and_main_cli(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    cg = _load("ci_gate")
    assert cg.evaluate([]) == ["needs: expected a JSON object"]
    assert cg.evaluate({"changes": "bad"}) == ["changes: missing or invalid job entry"]
    assert cg.evaluate({"changes": {"result": "success", "outputs": []}}) == ["changes.outputs: expected a JSON object"]
    assert cg.evaluate({"changes": {"result": "success", "outputs": None}, "rust": None}) == [
        "rust: invalid job entry (expected object)"
    ]

    monkeypatch.delenv("NEEDS_JSON", raising=False)
    assert cg.main() == 1
    assert "missing or empty" in capsys.readouterr().err

    monkeypatch.setenv("NEEDS_JSON", "   ")
    assert cg.main() == 1
    assert "missing or empty" in capsys.readouterr().err

    monkeypatch.setenv("NEEDS_JSON", "{not-json")
    assert cg.main() == 1
    assert "invalid NEEDS_JSON" in capsys.readouterr().err

    monkeypatch.setenv("NEEDS_JSON", "[]")
    assert cg.main() == 1
    assert "JSON object" in capsys.readouterr().err

    monkeypatch.setenv(
        "NEEDS_JSON",
        json.dumps({"changes": {"result": "success", "outputs": {"python": "true"}}, "python": {"result": "success"}}),
    )
    assert cg.main() == 0
    assert "OK:" in capsys.readouterr().out

    monkeypatch.setenv(
        "NEEDS_JSON",
        json.dumps({"changes": {"result": "success", "outputs": {"python": "true"}}, "python": {"result": "skipped"}}),
    )
    assert cg.main() == 1
    assert "FAIL:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 6. reproduce_paper_benchmarks.py
# ---------------------------------------------------------------------------


def test_reproduce_paper_benchmarks_edge_cases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rpb = _load("reproduce_paper_benchmarks")
    good = json.loads((SCRIPTS.parent / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))

    with pytest.raises(ValueError, match="JSON object"):
        rpb.validate_summary_schema([])  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="must be a list"):
        rpb.validate_summary_schema({**good, "benchmarks": "x", "benchmark_count": 1})
    with pytest.raises(ValueError, match="JSON object"):
        rpb.validate_summary_schema({**good, "benchmarks": ["not-a-dict"], "benchmark_count": 1})

    # find_cargo paths
    monkeypatch.setattr(rpb.shutil, "which", lambda _name: "/usr/bin/cargo")
    assert rpb.find_cargo() == "/usr/bin/cargo"

    fake_cargo_home = tmp_path / "cargo_home"
    fake_cargo_bin = fake_cargo_home / "bin" / "cargo"
    fake_cargo_bin.parent.mkdir(parents=True)
    fake_cargo_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    fake_cargo_bin.chmod(0o755)
    monkeypatch.setattr(rpb.shutil, "which", lambda _name: None)
    monkeypatch.setenv("CARGO_HOME", str(fake_cargo_home))
    assert rpb.find_cargo() == str(fake_cargo_bin)

    monkeypatch.delenv("CARGO_HOME", raising=False)
    monkeypatch.setattr(rpb.Path, "home", classmethod(lambda cls: tmp_path / "no_home"))
    with pytest.raises(FileNotFoundError, match="cargo"):
        rpb.find_cargo()

    # run_rust_benchmarks failure & parsing paths
    monkeypatch.setattr(rpb, "find_cargo", lambda: "/usr/bin/cargo")
    with mock.patch.object(rpb.subprocess, "run", return_value=SimpleNamespace(returncode=1, stdout="", stderr="boom")):
        with pytest.raises(RuntimeError, match="exit code 1"):
            rpb.run_rust_benchmarks()
    with mock.patch.object(rpb.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout="no json\n", stderr="")):
        with pytest.raises(RuntimeError, match="No PAPER_BENCHMARK_JSON"):
            rpb.run_rust_benchmarks()
    with mock.patch.object(
        rpb.subprocess,
        "run",
        return_value=SimpleNamespace(returncode=0, stdout="PAPER_BENCHMARK_JSON:{bad\n", stderr=""),
    ):
        with pytest.raises(ValueError, match="Malformed"):
            rpb.run_rust_benchmarks()
    with mock.patch.object(
        rpb.subprocess,
        "run",
        return_value=SimpleNamespace(returncode=0, stdout='PAPER_BENCHMARK_JSON:{"name":"missing-id"}\n', stderr=""),
    ):
        with pytest.raises(ValueError, match="'id' key"):
            rpb.run_rust_benchmarks()

    ok_stdout = 'PAPER_BENCHMARK_JSON:{"id":"b2","status":"PASS"}\nPAPER_BENCHMARK_JSON:{"id":"b1","status":"PASS"}\n'
    with mock.patch.object(rpb.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=ok_stdout, stderr="")):
        recs = rpb.run_rust_benchmarks()
    assert [r["id"] for r in recs] == ["b1", "b2"]

    bad_summary = tmp_path / "bad_summary.json"
    bad_summary.write_text("{corrupt", encoding="utf-8")
    monkeypatch.setattr(rpb, "SUMMARY_JSON_PATH", bad_summary)
    with mock.patch("sys.argv", ["reproduce_paper_benchmarks.py", "--verify-only"]):
        with pytest.raises(ValueError):
            rpb.main()

    with mock.patch("sys.argv", ["reproduce_paper_benchmarks.py", "--bad-flag"]):
        with pytest.raises(SystemExit) as exc:
            rpb.main()
    assert exc.value.code == 2
