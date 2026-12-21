"""Offline edge-case and hardening unit tests for build_hosted_cells, build_hosted_cells_batch, and upload_hosted_cells."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
import types
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str, suffix: str = "r8_t9w7_f") -> Any:
    mod_name = f"{name}_{suffix}"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _rot(seed: int) -> np.ndarray:
    q, _ = np.linalg.qr(np.random.default_rng(seed).normal(size=(3, 3)))
    return q * np.sign(np.linalg.det(q))


def _make_frame_case(center: np.ndarray | None = None) -> tuple[dict[str, Any], dict[str, Any], np.ndarray]:
    if center is None:
        center = np.array([10.0, 20.0, 30.0])
    rng = np.random.default_rng(42)
    b, r = _rot(11), _rot(17)
    x_local = rng.normal(scale=50.0, size=(8, 3))
    v_local = rng.normal(scale=100.0, size=(8, 3))
    arrays: dict[str, Any] = {k: x_local[:, i].astype("<f4") for i, k in enumerate(("x_kpc", "y_kpc", "z_kpc"))}
    arrays |= {k: v_local[:, i].astype("<f4") for i, k in enumerate(("vx_kms", "vy_kms", "vz_kms"))}
    meta: dict[str, Any] = {
        "num_cells": 8,
        "center_kpc": tuple(float(v) for v in center),
        "file_to_local_basis": b.tolist(),
        "v_sys_box_kms": (1.0, -2.0, 3.0),
        "rvir_kpc": 200.0,
        "box_size_kpc": 800.0,
    }
    return meta, arrays, r


def _write_valid_gas(
    tmp_path: Path,
    *,
    n: int = 16,
    code: int = 0,
    redshift: float = 0.0,
    box_size: float = 800.0,
    rvir: float = 200.0,
    center: tuple[float, float, float] = (100.0, 200.0, 300.0),
    vsys: tuple[float, float, float] | None = (0.0, 0.0, 0.0),
    extra_flags: int = 0,
    hsml: float = 1.0,
    temp: float = 1e4,
    mass: float = 1e5,
    pos_override: np.ndarray | None = None,
    vel_override: np.ndarray | None = None,
    basis_override: np.ndarray | None = None,
) -> tuple[Any, Path, Path]:
    br = _load("hdf5_mmap_bridge", "r8_t9w7_f_br")
    batch = _load("build_hosted_cells_batch")
    rows = np.array([[0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]], dtype=float)
    gal = {
        "center_kpc": list(center),
        "xhat": rows[0].tolist(),
        "yhat": rows[1].tolist(),
        "Lhat": rows[2].tolist(),
    }
    rng = np.random.default_rng(7)
    pos = rng.uniform(-200.0, 200.0, size=(3, n)) if pos_override is None else np.asarray(pos_override, dtype=float)
    vel = rng.normal(scale=20.0, size=(3, n)) if vel_override is None else np.asarray(vel_override, dtype=float)
    f4 = lambda a: np.ascontiguousarray(a, dtype="<f4")  # noqa: E731
    arrays: dict[str, Any] = {k: f4(pos[i]) for i, k in enumerate(("x_kpc", "y_kpc", "z_kpc"))}
    for i, k in enumerate(("vx_kms", "vy_kms", "vz_kms")):
        arrays[k] = f4(vel[i])
    arrays["nh_cm3"] = f4(np.full(n, 1e-3))
    arrays["temp_k"] = f4(np.full(n, temp))
    arrays["z_zsun"] = f4(np.full(n, 0.2))
    arrays["hsml_kpc"] = f4(np.full(n, hsml))
    arrays["mass_msun"] = f4(np.full(n, mass))
    arrays["x_hi"] = f4(np.full(n, 0.1))
    for k in (*br.CGS1_ELEMENT_KEYS, "elem_h_frac"):
        arrays[k] = f4(np.full(n, 0.01))
    if extra_flags & batch.FLAG["bfield"]:
        for k in ("bx_ug", "by_ug", "bz_ug"):
            arrays[k] = f4(np.full(n, 0.5))
    if extra_flags & batch.FLAG["ne"]:
        arrays["ne_cm3"] = f4(np.full(n, 1e-4))
    if extra_flags & batch.FLAG["sfr"]:
        arrays["sfr_msun_yr"] = f4(np.full(n, 0.0))
    if extra_flags & batch.FLAG["dust"]:
        arrays["dust_msun"] = f4(np.full(n, 1.0))
    meta: dict[str, Any] = {
        "num_cells": n,
        "redshift": redshift,
        "box_size_kpc": box_size,
        "center_kpc": center,
        "rvir_kpc": rvir,
        "code_type": code,
        "xhat": (1.0, 0.0, 0.0),
        "yhat": (0.0, 1.0, 0.0),
        "lhat": (0.0, 0.0, 1.0),
        "cosmology": (0.6774, 0.3089, 0.6911) if extra_flags & batch.FLAG["cosmo"] else None,
        "vsys_kms": vsys,
        "file_to_local_basis": (rows if basis_override is None else basis_override).tolist(),
    }
    gas = tmp_path / "gas.cgs1"
    with open(gas, "wb") as f:
        br.write_cgs1(f, meta, arrays, None)
    gal_path = tmp_path / "galaxy.json"
    gal_path.write_text(json.dumps(gal), encoding="utf-8")
    return batch, gas, gal_path


# ---------------------------------------------------------------------------
# scripts/build_hosted_cells.py
# ---------------------------------------------------------------------------


def test_bhc_load_bridge_missing_spec_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    bhc = _load("build_hosted_cells")
    mod = bhc.load_bridge()
    assert hasattr(mod, "write_cgs1")

    monkeypatch.setattr(bhc.importlib.util, "spec_from_file_location", lambda *_a, **_kw: None)
    with pytest.raises(RuntimeError, match="unable to load bridge"):
        bhc.load_bridge()


def test_bhc_to_viz_frame_rejects_bad_scalars_and_non_finite_vectors() -> None:
    bhc = _load("build_hosted_cells")
    meta, arrays, r = _make_frame_case()
    center = list(meta["center_kpc"])

    for bad_r200 in (float("nan"), float("inf"), -1.0, True):
        with pytest.raises(ValueError, match="r200c_kpc"):
            bhc.to_viz_frame(dict(meta), dict(arrays), r.tolist(), center, bad_r200, 400.0)
    for bad_half in (float("nan"), float("-inf"), 0.0, -10.0, False):
        with pytest.raises(ValueError, match="half_kpc"):
            bhc.to_viz_frame(dict(meta), dict(arrays), r.tolist(), center, 200.0, bad_half)

    bad_rows = r.copy()
    bad_rows[0, 0] = float("nan")
    with pytest.raises(ValueError, match="orthonormal"):
        bhc.to_viz_frame(dict(meta), dict(arrays), bad_rows.tolist(), center, 200.0, 400.0)

    bad_meta_center = dict(meta, center_kpc=(float("inf"), 20.0, 30.0))
    with pytest.raises(ValueError, match="centre"):
        bhc.to_viz_frame(bad_meta_center, dict(arrays), r.tolist(), center, 200.0, 400.0)

    huge_vsys_meta = dict(meta, v_sys_box_kms=(1e308, 0.0, 0.0))
    with pytest.raises(ValueError, match="velocity"):
        bhc.to_viz_frame(
            huge_vsys_meta, dict(arrays), r.tolist(), center, 200.0, 400.0, subhalo_vel_kms=(-1e308, 0.0, 0.0)
        )

    with pytest.raises(ValueError, match="velocity"):
        bhc.to_viz_frame(dict(meta), dict(arrays), r.tolist(), center, 200.0, 400.0, subhalo_vel_kms=(1.0, 2.0))


def test_bhc_to_viz_frame_validates_blocks_atomically() -> None:
    bhc = _load("build_hosted_cells")
    meta, arrays, r = _make_frame_case()
    center = list(meta["center_kpc"])

    # Missing y_kpc / z_kpc component.
    incomplete = {"x_kpc": np.zeros(3, dtype="<f4")}
    with pytest.raises(ValueError, match="incomplete vector block"):
        bhc.to_viz_frame(dict(meta), incomplete, r.tolist(), center, 200.0, 400.0)

    # Mismatched length.
    mismatch = {
        "x_kpc": np.zeros(3, dtype="<f4"),
        "y_kpc": np.zeros(2, dtype="<f4"),
        "z_kpc": np.zeros(3, dtype="<f4"),
    }
    with pytest.raises(ValueError, match="matching length"):
        bhc.to_viz_frame(dict(meta), mismatch, r.tolist(), center, 200.0, 400.0)

    # Non-1D component.
    two_d = {k: np.zeros((2, 1), dtype="<f4") for k in ("x_kpc", "y_kpc", "z_kpc")}
    with pytest.raises(ValueError, match="1-D"):
        bhc.to_viz_frame(dict(meta), two_d, r.tolist(), center, 200.0, 400.0)

    # Float32 overflow after rotation.
    overflow = {
        "x_kpc": np.array([1e39], dtype=np.float64),
        "y_kpc": np.array([0.0], dtype=np.float64),
        "z_kpc": np.array([0.0], dtype=np.float64),
    }
    with pytest.raises(ValueError, match="float32 overflow"):
        bhc.to_viz_frame(dict(meta), overflow, r.tolist(), center, 200.0, 400.0)

    # Atomicity: valid position block must not be mutated if velocity block has NaN.
    orig_x = arrays["x_kpc"].copy()
    orig_basis = meta["file_to_local_basis"]
    arrays["vx_kms"][3] = np.nan
    with pytest.raises(ValueError, match="non-finite"):
        bhc.to_viz_frame(meta, arrays, r.tolist(), center, 200.0, 400.0)
    np.testing.assert_array_equal(arrays["x_kpc"], orig_x)
    assert meta["file_to_local_basis"] == orig_basis


def test_bhc_to_viz_frame_empty_bh_and_bfield_and_refuse_subsample_path(tmp_path: Path) -> None:
    bhc = _load("build_hosted_cells")
    meta, _, r = _make_frame_case()
    empty = np.array([], dtype="<f4")
    arrays: dict[str, Any] = {k: empty.copy() for keys in bhc.VECTOR_KEYS for k in keys}
    arrays["_black_holes"] = {k: empty.copy() for k in (*bhc.VECTOR_KEYS[0], *bhc.VECTOR_KEYS[1])}
    stars = {k: empty.copy() for k in (*bhc.VECTOR_KEYS[0], *bhc.VECTOR_KEYS[1])}
    bhc.to_viz_frame(meta, arrays, r.tolist(), list(meta["center_kpc"]), 0.0, 250.0, stars=stars)
    assert meta["rvir_kpc"] == 0.0 and meta["box_size_kpc"] == 500.0
    assert arrays["_black_holes"]["x_kpc"].shape == (0,)

    # refuse_subsample handles Path input cleanly and rejects blank / NUL paths.
    with pytest.raises(ValueError, match="6000000"):
        bhc.refuse_subsample(Path("/native/fire2/m12f/cutout_slim_R400.hdf5"), bhc.SUBSAMPLE_CELLS)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="valid non-empty path"):
        bhc.refuse_subsample("   ")
    with pytest.raises(ValueError, match="valid non-empty path"):
        bhc.refuse_subsample("bad\x00path.hdf5")
    bhc.refuse_subsample(tmp_path / "tng50" / "cutout.hdf5", bhc.SUBSAMPLE_CELLS)  # type: ignore[arg-type]


def test_bhc_build_and_build_gas_only_atomic_and_main(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    bhc = _load("build_hosted_cells")
    meta, arrays, r = _make_frame_case()
    arrays["elem_c_frac"] = np.full(8, 0.01, dtype="<f4")
    arrays["elem_h_frac"] = np.full(8, 0.74, dtype="<f4")
    arrays["sfr_msun_yr"] = np.zeros(8, dtype="<f4")
    arrays["_black_holes"] = {k: np.zeros(1, dtype="<f4") for k in (*bhc.VECTOR_KEYS[0], *bhc.VECTOR_KEYS[1])}
    written: dict[str, Any] = {}

    def fake_write(f: Any, m: dict[str, Any], a: dict[str, Any], s: Any) -> None:
        written["stars"] = s
        written["has_bh"] = "_black_holes" in a
        f.write(b"FAKECGS1")

    fake_br = types.SimpleNamespace(
        CGS1_ELEMENT_KEYS=("elem_c_frac",),
        load_parttype0_multifile=lambda _p: (dict(meta), {k: (v.copy() if hasattr(v, "copy") else v) for k, v in arrays.items()}, None, {"src": "mock"}),
        write_cgs1=fake_write,
    )
    monkeypatch.setattr(bhc, "load_bridge", lambda: fake_br)

    gal_path = tmp_path / "galaxy.json"
    gal_path.write_text(
        json.dumps(
            {
                "xhat": r[0].tolist(),
                "yhat": r[1].tolist(),
                "Lhat": r[2].tolist(),
                "center_kpc": list(meta["center_kpc"]),
                "R200c_kpc": 200.0,
                "SubhaloVel_kms": [0.0, 0.0, 0.0],
            }
        ),
        encoding="utf-8",
    )
    out_gas = tmp_path / "sub" / "gas.cgs1"
    res_gas = bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(gal_path), str(out_gas))
    assert res_gas["cells"] == 8 and out_gas.read_bytes() == b"FAKECGS1"
    assert written["stars"] is None and not written["has_bh"]

    # Reject bad half_kpc, non-dict galaxy.json, negative/bool num_cells.
    with pytest.raises(ValueError, match="half_kpc"):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(gal_path), str(out_gas), half_kpc=float("nan"))
    bad_gal = tmp_path / "bad_gal.json"
    bad_gal.write_text("[]", encoding="utf-8")
    with pytest.raises(ValueError, match="JSON object"):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(bad_gal), str(out_gas))

    fake_br.load_parttype0_multifile = lambda _p: ({"num_cells": -1}, dict(arrays), None, {})
    with pytest.raises(ValueError, match="num_cells"):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(gal_path), str(out_gas))
    fake_br.load_parttype0_multifile = lambda _p: ({"num_cells": True}, dict(arrays), None, {})
    with pytest.raises(ValueError, match="num_cells"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(tmp_path / "manifest.json"), str(out_gas))
    fake_br.load_parttype0_multifile = lambda _p: ("bad", {}, None, {})
    with pytest.raises(ValueError, match="invalid bridge payload"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(tmp_path / "manifest.json"), str(out_gas))

    # Restore valid payload and test build() + atomic failure cleanup + main().
    fake_br.load_parttype0_multifile = lambda _p: (dict(meta), {k: (v.copy() if hasattr(v, "copy") else v) for k, v in arrays.items()}, None, {"ok": True})
    man_path = tmp_path / "manifest.json"
    man_path.write_text("[]", encoding="utf-8")
    with pytest.raises(ValueError, match="JSON object"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas))
    man_path.write_text(json.dumps({"galaxy": [], "frame": {}, "levels": {}}), encoding="utf-8")
    with pytest.raises(ValueError, match="JSON objects"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas))
    man_path.write_text(json.dumps({"galaxy": {}, "frame": {}, "levels": {"L0": []}}), encoding="utf-8")
    with pytest.raises(ValueError, match="levels.L0"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas))

    man_path.write_text(
        json.dumps(
            {
                "galaxy": {"center_kpc": list(meta["center_kpc"]), "R200c_kpc": 210.0},
                "frame": {"rows": r.tolist()},
                "levels": {"L0": {"half_kpc": 400.0}},
            }
        ),
        encoding="utf-8",
    )
    res_full = bhc.build(str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas))
    assert res_full["cells"] == 8 and res_full["has_sfr"] is True and res_full["rvir_kpc"] == 210.0

    # Failure inside write_cgs1 cleans up temporary file and preserves existing target.
    def boom_write(f: Any, *_a: Any) -> None:
        f.write(b"PARTIAL")
        raise OSError("disk full")

    fake_br.write_cgs1 = boom_write
    with pytest.raises(OSError, match="disk full"):
        bhc.build(str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas))
    assert out_gas.read_bytes() == b"FAKECGS1"
    assert not list(out_gas.parent.glob("*.tmp"))

    # main() returns 0 on success and 1 with stderr message on error.
    fake_br.write_cgs1 = fake_write
    monkeypatch.setattr(sys, "argv", ["build_hosted_cells.py", str(tmp_path / "cutout.hdf5"), str(man_path), str(out_gas)])
    assert bhc.main() == 0
    assert json.loads(capsys.readouterr().err)["cells"] == 8

    monkeypatch.setattr(sys, "argv", ["build_hosted_cells.py", str(tmp_path / "cutout.hdf5"), str(man_path), "   "])
    assert bhc.main() == 1
    assert "error:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# scripts/build_hosted_cells_batch.py
# ---------------------------------------------------------------------------


def test_batch_load_builder_and_sha256(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    batch = _load("build_hosted_cells_batch")
    builder = batch.load_builder()
    assert hasattr(builder, "build_gas_only")

    sample = tmp_path / "payload.bin"
    sample.write_bytes(b"halosight-cgs1")
    assert batch.sha256(sample) == hashlib.sha256(b"halosight-cgs1").hexdigest()
    empty = tmp_path / "empty.bin"
    empty.write_bytes(b"")
    assert batch.sha256(empty) == hashlib.sha256(b"").hexdigest()

    monkeypatch.setattr(batch.importlib.util, "spec_from_file_location", lambda *_a, **_kw: None)
    with pytest.raises(RuntimeError, match="unable to load build_hosted_cells"):
        batch.load_builder()


def test_batch_verify_edge_cases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    batch_extra_flags = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 9)
    batch, gas, gal = _write_valid_gas(tmp_path, extra_flags=batch_extra_flags)
    rec = batch.verify(str(gas), str(gal))
    assert rec["cells"] == 16 and rec["flags"] & batch_extra_flags == batch_extra_flags

    # Bad half_kpc.
    for bad_half in (0.0, -10.0, float("nan"), float("inf"), True, "bad"):
        with pytest.raises(AssertionError, match="half_kpc"):
            batch.verify(str(gas), str(gal), half_kpc=bad_half)  # type: ignore[arg-type]

    # Missing gas file and directory path.
    with pytest.raises(AssertionError, match="regular file"):
        batch.verify(str(tmp_path / "missing.cgs1"), str(gal))
    with pytest.raises(AssertionError, match="regular file"):
        batch.verify(str(tmp_path), str(gal))

    # Degenerate zero frame in galaxy.json.
    bad_gal = tmp_path / "deg_gal.json"
    bad_gal.write_text(
        json.dumps({"center_kpc": [100.0, 200.0, 300.0], "xhat": [0, 0, 0], "yhat": [0, 0, 0], "Lhat": [0, 0, 0]}),
        encoding="utf-8",
    )
    with pytest.raises(AssertionError, match="orthonormal"):
        batch.verify(str(gas), str(bad_gal))

    # Non-finite header scalar.
    _, gas_nan_hdr, gal_nan_hdr = _write_valid_gas(tmp_path, rvir=float("nan"))
    with pytest.raises(AssertionError, match="non-finite CGS1 header"):
        batch.verify(str(gas_nan_hdr), str(gal_nan_hdr))

    # Non-zero vsys trailer and NaN vsys trailer.
    _, gas_vsys, gal_vsys = _write_valid_gas(tmp_path, vsys=(1.0, 0.0, 0.0))
    with pytest.raises(AssertionError, match="trailer vsys"):
        batch.verify(str(gas_vsys), str(gal_vsys))
    _, gas_vsys_nan, gal_vsys_nan = _write_valid_gas(tmp_path, vsys=(float("nan"), 0.0, 0.0))
    with pytest.raises(AssertionError, match="trailer vsys"):
        batch.verify(str(gas_vsys_nan), str(gal_vsys_nan))

    # Negative hsml_kpc.
    _, gas_neg_hsml, gal_neg_hsml = _write_valid_gas(tmp_path, hsml=-1.0)
    with pytest.raises(AssertionError, match="negative hsml_kpc"):
        batch.verify(str(gas_neg_hsml), str(gal_neg_hsml))

    # Non-finite column (temp=nan) and non-positive temp.
    _, gas_nan_t, gal_nan_t = _write_valid_gas(tmp_path, temp=float("nan"))
    with pytest.raises(AssertionError, match="non-finite values"):
        batch.verify(str(gas_nan_t), str(gal_nan_t))
    _, gas_zero_m, gal_zero_m = _write_valid_gas(tmp_path, mass=0.0)
    with pytest.raises(AssertionError, match="zero mass"):
        batch.verify(str(gas_zero_m), str(gal_zero_m))

    # Finite float32 coordinates whose square overflows float32 (~1e20 -> 1e40 = inf in f32).
    huge_pos = np.zeros((3, 16), dtype=np.float64)
    huge_pos[0, 0] = 1e20
    _, gas_huge, gal_huge = _write_valid_gas(tmp_path, pos_override=huge_pos)
    # Must raise cutout bounds (NOT spurious float32 non-finite radius error).
    with pytest.raises(AssertionError, match="outside the cutout"):
        batch.verify(str(gas_huge), str(gal_huge))

    # Size exceeding MAX_BYTES cap.
    monkeypatch.setattr(batch, "MAX_BYTES", 10)
    _, gas_ok, gal_ok = _write_valid_gas(tmp_path)
    with pytest.raises(AssertionError, match="server cap"):
        batch.verify(str(gas_ok), str(gal_ok))

    # Missing flags: overwrite flags to drop elem/hfrac and basis.
    monkeypatch.setattr(batch, "MAX_BYTES", 512 * 1024 * 1024)
    raw = bytearray(gas_ok.read_bytes())
    hdr = list(batch.HEADER.unpack(raw[: batch.HEADER.size]))
    hdr[-1] = batch.FLAG["basis"]
    raw[: batch.HEADER.size] = batch.HEADER.pack(*hdr)
    no_elem = tmp_path / "no_elem.cgs1"
    no_elem.write_bytes(raw)
    with pytest.raises(AssertionError, match="tracked element fractions"):
        batch.verify(str(no_elem), str(gal_ok))

    hdr[-1] = batch.FLAG["elem"] | batch.FLAG["hfrac"] | batch.FLAG["bh"]
    raw[: batch.HEADER.size] = batch.HEADER.pack(*hdr)
    has_bh = tmp_path / "has_bh.cgs1"
    has_bh.write_bytes(raw)
    with pytest.raises(AssertionError, match="stars or black holes"):
        batch.verify(str(has_bh), str(gal_ok))


def test_batch_objects_url_and_path_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    batch = _load("build_hosted_cells_batch")
    # Real catalog smoke check (read-only, skips local data/gal/ 488530).
    real_plan = {"suites": [{"scale": "CGM", "suite": "TNG50-1", "source": "/scratch/x/<id>/cutout.hdf5"}]}
    objs = batch.objects("TNG50*", real_plan)
    assert objs and all(o["id"] != "488530" and o["path"].endswith("gas.cgs1") for o in objs)

    cat_path = tmp_path / "catalog.json"
    monkeypatch.setattr(batch, "CATALOG", cat_path)

    with pytest.raises(ValueError, match="suites"):
        batch.objects("X", {})

    # Invalid source template.
    cat_path.write_text("[]", encoding="utf-8")
    with pytest.raises(ValueError, match="source template"):
        batch.objects("X", {"suites": [{"scale": "CGM", "suite": "X", "source": "relative/no-id"}]})

    plan = {"suites": [{"scale": "CGM", "suite": "X", "source": "/data/x/<id>/cutout.hdf5"}]}
    for bad_entry, msg in (
        ({"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": 123}, "invalid baseUrl"),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "file:///datasets/tanmay-starslab/r/resolve/main/1/"},
            "unsupported baseUrl",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "ftp://hf.co/datasets/tanmay-starslab/r/resolve/main/1/"},
            "unsupported baseUrl",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "https:///datasets/tanmay-starslab/r/resolve/main/1/"},
            "unsupported baseUrl",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "../evil", "baseUrl": "https://hf.co/datasets/tanmay-starslab/r/resolve/main/1/"},
            "invalid rawId",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "https://hf.co/datasets/tanmay-starslab/bad$repo/resolve/main/1/"},
            "invalid HF repo",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "https://hf.co/datasets/tanmay-starslab/r/resolve/main/../1/"},
            "invalid HF object path",
        ),
        (
            {"scale": "CGM", "suite": "X", "rawId": "1", "baseUrl": "https://hf.co/datasets/tanmay-starslab/r/resolve/main/1"},
            "invalid HF object path",
        ),
    ):
        cat_path.write_text(json.dumps([bad_entry]), encoding="utf-8")
        with pytest.raises(ValueError, match=msg):
            batch.objects("X", plan)

    # Query/fragment stripped cleanly; local data/gal/ skipped.
    cat_path.write_text(
        json.dumps(
            [
                {"scale": "CGM", "suite": "X", "rawId": "local", "baseUrl": "data/gal/"},
                {
                    "scale": "CGM",
                    "suite": "X",
                    "rawId": "42",
                    "baseUrl": "https://huggingface.co/datasets/tanmay-starslab/my-repo/resolve/main/42/?download=1#top",
                },
            ]
        ),
        encoding="utf-8",
    )
    parsed = batch.objects("X", plan)
    assert parsed == [
        {
            "id": "42",
            "suite": "X",
            "repo": "my-repo",
            "path": "42/gas.cgs1",
            "cutout": "/data/x/42/cutout_slim_R400.hdf5",
            "galaxy": "/data/x/42/galaxy.json",
        }
    ]


def test_batch_cell_count_plan_build_and_main(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    batch = _load("build_hosted_cells_batch")

    # Mock h5py offline for cell_count().
    class _FakeH5:
        def __init__(self, payload: dict[str, Any]) -> None:
            self._payload = payload

        def __enter__(self) -> _FakeH5:
            return self

        def __exit__(self, *_a: Any) -> None:
            return None

        def __contains__(self, key: object) -> bool:
            return key in self._payload

        def __getitem__(self, key: str) -> Any:
            return self._payload[key]

    h5_payload: dict[str, Any] = {"PartType0/Coordinates": types.SimpleNamespace(shape=(250, 3))}
    monkeypatch.setitem(sys.modules, "h5py", types.SimpleNamespace(File=lambda *_a, **_kw: _FakeH5(h5_payload)))
    assert batch.cell_count("dummy.hdf5") == 250
    h5_payload.clear()
    with pytest.raises(ValueError, match="missing PartType0/Coordinates"):
        batch.cell_count("dummy.hdf5")
    h5_payload["PartType0/Coordinates"] = types.SimpleNamespace(shape=())
    with pytest.raises(ValueError, match="invalid PartType0/Coordinates shape"):
        batch.cell_count("dummy.hdf5")

    # plan() with synthetic catalog, s+l tiers, skip rules, --ids, --limit, and mocked sbatch.
    plan_file = tmp_path / "plan.json"
    plan_file.write_text(json.dumps({"suites": [{"scale": "CGM", "suite": "S1", "source": f"{tmp_path}/<id>/c.hdf5"}]}), encoding="utf-8")
    obj_specs = []
    for oid, cells in (("1", 100), ("2", 2_000_000), ("3", 10_000_000), ("4", 50)):
        d = tmp_path / oid
        d.mkdir()
        if oid != "4":
            (d / "cutout_slim_R400.hdf5").write_bytes(b"h5")
            (d / "galaxy.json").write_text("{}", encoding="utf-8")
        obj_specs.append(
            {
                "id": oid,
                "suite": "S1",
                "repo": "r1",
                "path": f"{oid}/gas.cgs1",
                "cutout": str(d / "cutout_slim_R400.hdf5"),
                "galaxy": str(d / "galaxy.json"),
                "_cells": cells,
            }
        )
    by_cutout = {o["cutout"]: o["_cells"] for o in obj_specs}
    monkeypatch.setattr(batch, "objects", lambda _s, _p: [{k: v for k, v in o.items() if k != "_cells"} for o in obj_specs])
    monkeypatch.setattr(batch, "cell_count", lambda c: by_cutout[c])
    sub_calls: list[list[str]] = []
    monkeypatch.setattr(
        batch.subprocess,
        "run",
        lambda cmd, **_kw: (sub_calls.append(cmd), types.SimpleNamespace(stdout="Submitted batch job 99\n"))[1],
    )

    root = tmp_path / "out_root"
    args_bad = types.SimpleNamespace(suite="S1", plan=str(plan_file), ids=None, limit=0, root=str(root), submit=False)
    with pytest.raises(ValueError, match="--limit"):
        batch.plan(args_bad)
    args_bad.limit = -2
    with pytest.raises(ValueError, match="--limit"):
        batch.plan(args_bad)

    args_ok = types.SimpleNamespace(suite="*", plan=str(plan_file), ids=None, limit=None, root=str(root), submit=True)
    assert batch.plan(args_ok) == 0
    jobs_doc = json.loads((root / "jobs_suite.json").read_text(encoding="utf-8"))
    assert [j["id"] for j in jobs_doc["jobs"]] == ["1", "2"]
    assert {s["id"] for s in jobs_doc["skipped"]} == {"3", "4"}
    assert len(sub_calls) == 2 and all(cmd[0] == "sbatch" for cmd in sub_calls)
    assert (root / "code" / "scripts" / "build_hosted_cells.py").is_file()

    # --ids trims whitespace and --limit spreads across cell counts.
    args_lim = types.SimpleNamespace(suite="S1", plan=str(plan_file), ids=" 1 , 2 ", limit=1, root=str(root), submit=False)
    assert batch.plan(args_lim) == 0
    jobs_lim = json.loads((root / "jobs_S1.json").read_text(encoding="utf-8"))
    assert len(jobs_lim["jobs"]) == 1 and jobs_lim["jobs"][0]["id"] == "1"

    # build() happy path + negative/oob index + path traversal rejection.
    good_job = {
        "id": "1",
        "suite": "S1",
        "repo": "r1",
        "path": "1/gas.cgs1",
        "cutout": str(tmp_path / "1" / "cutout_slim_R400.hdf5"),
        "galaxy": str(tmp_path / "1" / "galaxy.json"),
    }
    jobs_path = root / "run_jobs.json"
    jobs_path.write_text(json.dumps({"root": str(root), "jobs": [good_job]}), encoding="utf-8")
    monkeypatch.setattr(
        batch,
        "load_builder",
        lambda: types.SimpleNamespace(
            build_gas_only=lambda _c, _g, out: (Path(out).parent.mkdir(parents=True, exist_ok=True), Path(out).write_bytes(b"OK"), {"cells": 1})[2]
        ),
    )
    monkeypatch.setattr(
        batch,
        "verify",
        lambda _out, _g: {"cells": 1, "bytes": 2, "sha256": "a" * 64, "max_r_kpc": 10.0},
    )
    assert batch.build(types.SimpleNamespace(jobs=str(jobs_path), index="0")) == 0
    built_gas = root / "hf" / "r1" / "1" / "gas.cgs1"
    assert Path(f"{built_gas}.json").is_file()
    assert Path(f"{built_gas}.sha256").read_text(encoding="utf-8") == f"{'a' * 64}  gas.cgs1\n"
    capsys.readouterr()

    for bad_idx in ("-1", "1"):
        with pytest.raises(ValueError, match="out of range"):
            batch.build(types.SimpleNamespace(jobs=str(jobs_path), index=bad_idx))

    esc_jobs = root / "esc_jobs.json"
    esc_jobs.write_text(json.dumps({"root": str(root), "jobs": [{**good_job, "path": "../../escape.cgs1"}]}), encoding="utf-8")
    with pytest.raises(ValueError, match="escapes staging root"):
        batch.build(types.SimpleNamespace(jobs=str(esc_jobs), index="0"))

    bad_repo_jobs = root / "bad_repo_jobs.json"
    bad_repo_jobs.write_text(json.dumps({"root": str(root), "jobs": [{**good_job, "repo": "../bad"}]}), encoding="utf-8")
    with pytest.raises(ValueError, match="invalid HF repo"):
        batch.build(types.SimpleNamespace(jobs=str(bad_repo_jobs), index="0"))

    # main() returns 1 cleanly on error.
    monkeypatch.setattr(sys, "argv", ["build_hosted_cells_batch.py", "build", str(jobs_path), "-1"])
    assert batch.main() == 1
    assert "error:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# scripts/upload_hosted_cells.py
# ---------------------------------------------------------------------------


def test_upload_repo_validation_redaction_and_429_detection(monkeypatch: pytest.MonkeyPatch) -> None:
    up = _load("upload_hosted_cells")

    for ok_repo in ("tng50-mwm31-web-1", "my_repo.v2", "A1"):
        up._validate_repo(ok_repo)
    for bad_repo in ("", ".", "..", "a/../b", "a/b", "a\\b", "bad repo", 42):
        with pytest.raises(ValueError, match="invalid dataset repo"):
            up._validate_repo(bad_repo)  # type: ignore[arg-type]

    monkeypatch.setenv("HF_TOKEN", "custom-env-token-xyz")
    redacted = up._redact_secrets(
        "failed with hf_AbCdEfGh12345678, Authorization: Bearer eyJhbGciOiJ.abc, token=custom-env-token-xyz"
    )
    assert "hf_AbCdEfGh12345678" not in redacted
    assert "eyJhbGciOiJ.abc" not in redacted
    assert "custom-env-token-xyz" not in redacted
    assert "***REDACTED***" in redacted

    class _HttpErr(Exception):
        def __init__(self, msg: str, status_code: int | None = None, resp_code: int | None = None) -> None:
            super().__init__(msg)
            self.status_code = status_code
            self.response = types.SimpleNamespace(status_code=resp_code) if resp_code is not None else None

    for yes in (
        _HttpErr("rate limit", resp_code=429),
        _HttpErr("rate limit", status_code=429),
        RuntimeError("HTTP 429"),
        RuntimeError("HTTP/1.1 429 Too Many Requests"),
        RuntimeError("status_code=429"),
        RuntimeError("status: 429"),
        RuntimeError("429"),
        RuntimeError("429 rate limited"),
        RuntimeError("Too Many Requests"),
    ):
        assert up._is_http_429(yes) is True, f"expected 429 for {yes!r}"

    for no in (
        _HttpErr("HTTP 429 mentioned in text", resp_code=404),
        _HttpErr("rate limit", status_code=500),
        RuntimeError("failed uploading object 142900"),
        RuntimeError("42912 bytes written"),
        RuntimeError("/429/gas.cgs1 not found"),
        RuntimeError("file_429.cgs1 corrupt"),
        RuntimeError("status 404 for id 429"),
    ):
        assert up._is_http_429(no) is False, f"unexpected 429 for {no!r}"


def test_upload_pending_edge_cases(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    up = _load("upload_hosted_cells")
    assert up.pending(tmp_path, {}, None) == {}

    with pytest.raises(ValueError, match="JSON object"):
        up.pending(tmp_path, [], None)  # type: ignore[arg-type]

    def stage(repo: str, sub: str, payload: bytes, rec: str | dict[str, Any]) -> None:
        d = tmp_path / "hf" / repo / sub
        d.mkdir(parents=True, exist_ok=True)
        (d / "gas.cgs1").write_bytes(payload)
        raw = rec if isinstance(rec, str) else json.dumps(rec)
        (d / "gas.cgs1.json").write_text(raw, encoding="utf-8")

    stage("repo-a", "10", b"abcd", {"bytes": 4, "sha256": "s10"})
    stage("repo-a", "11", b"efgh", {"bytes": 4, "sha256": "s11"})
    stage("repo-a", "12", b"ijkl", {"bytes": 99, "sha256": "s12"})  # size mismatch
    stage("repo-a", "13", b"mnop", "{bad json")
    stage("repo-a", "14", b"qrst", ["not-a-dict"])
    stage("repo-a", "15", b"uvwx", {"bytes": True, "sha256": "s15"})
    stage("repo-a", "16", b"yz01", {"bytes": 4, "sha256": "  "})
    stage("repo-b", "20", b"1234", {"bytes": 4, "sha256": "s20"})
    stage("bad..repo", "30", b"5678", {"bytes": 4, "sha256": "s30"})
    (tmp_path / "hf" / "repo-a" / "dirrec" / "gas.cgs1.json").mkdir(parents=True)

    manifest = {"repo-a/11/gas.cgs1": {"sha256": "s11"}, "repo-a/10/gas.cgs1": "corrupt-entry"}
    todo = up.pending(tmp_path, manifest, None)
    assert list(todo.keys()) == ["repo-a", "repo-b"]
    assert [p for p, _ in todo["repo-a"]] == ["10/gas.cgs1"]
    assert [p for p, _ in todo["repo-b"]] == ["20/gas.cgs1"]
    err = capsys.readouterr().err
    assert "invalid record JSON" in err and "invalid record metadata" in err and "does not match" in err

    only_b = up.pending(tmp_path, manifest, "repo-b")
    assert list(only_b.keys()) == ["repo-b"]


def test_upload_retry_bounds_and_path_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    up = _load("upload_hosted_cells")
    sleeps: list[float] = []
    monkeypatch.setattr(up.time, "sleep", sleeps.append)

    # Validation checks before calling API.
    fake_api = types.SimpleNamespace(upload_folder=lambda **_kw: types.SimpleNamespace(oid="deadbeef"))
    with pytest.raises(ValueError, match="no files"):
        up.upload(fake_api, "repo-a", [], tmp_path)
    with pytest.raises(ValueError, match="invalid dataset repo"):
        up.upload(fake_api, "../repo", ["1/gas.cgs1"], tmp_path)
    for bad_rel in ("", "/abs/gas.cgs1", "../gas.cgs1", "a\\b/gas.cgs1", "a\x00/gas.cgs1"):
        with pytest.raises(ValueError, match="invalid upload path"):
            up.upload(fake_api, "repo-a", [bad_rel], tmp_path)

    # Happy path returns oid, string fallback, or "" for None.
    assert up.upload(fake_api, "repo-a", ["1/gas.cgs1"], tmp_path) == "deadbeef"
    assert up.upload(types.SimpleNamespace(upload_folder=lambda **_kw: "commit-str"), "repo-a", ["1/gas.cgs1"], tmp_path) == "commit-str"
    assert up.upload(types.SimpleNamespace(upload_folder=lambda **_kw: None), "repo-a", ["1/gas.cgs1"], tmp_path) == ""

    # Bounded 429 retry (8 attempts, 7 sleeps capped at 600s).
    calls = 0

    def always_429(**_kw: Any) -> Any:
        nonlocal calls
        calls += 1
        raise RuntimeError("HTTP 429 Too Many Requests")

    with pytest.raises(RuntimeError, match="429"):
        up.upload(types.SimpleNamespace(upload_folder=always_429), "repo-a", ["1/gas.cgs1"], tmp_path)
    assert calls == up.MAX_UPLOAD_ATTEMPTS
    assert sleeps == [30, 60, 120, 240, 480, 600, 600]

    # Non-429 error containing digits "429" must NOT retry.
    sleeps.clear()
    calls = 0

    def non_429(**_kw: Any) -> Any:
        nonlocal calls
        calls += 1
        raise RuntimeError("object 142900 missing")

    with pytest.raises(RuntimeError, match="142900"):
        up.upload(types.SimpleNamespace(upload_folder=non_429), "repo-a", ["1/gas.cgs1"], tmp_path)
    assert calls == 1 and sleeps == []


def test_upload_main_dry_run_resume_and_secret_redaction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    up = _load("upload_hosted_cells")

    for oid in ("1", "2", "3"):
        d = tmp_path / "hf" / "repo-a" / oid
        d.mkdir(parents=True)
        (d / "gas.cgs1").write_bytes(b"data")
        (d / "gas.cgs1.json").write_text(json.dumps({"bytes": 4, "sha256": f"sha-{oid}"}), encoding="utf-8")

    # Invalid --batch returns 2.
    for bad_batch in ("0", "-3"):
        monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path), "--batch", bad_batch])
        assert up.main() == 2
        assert "--batch" in capsys.readouterr().err

    # --dry-run does not import huggingface_hub or dataset_conformance.
    monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path), "--dry-run"])
    assert up.main() == 0
    assert "3 files pending in 1 datasets" in capsys.readouterr().out

    # Corrupt upload_manifest.json fails cleanly without overwriting.
    mpath = tmp_path / "upload_manifest.json"
    mpath.write_text("{corrupt", encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path), "--dry-run"])
    assert up.main() == 1
    assert mpath.read_text(encoding="utf-8") == "{corrupt"
    capsys.readouterr()
    mpath.unlink()

    # Mock dataset_conformance and huggingface_hub for offline end-to-end upload + resume.
    created: list[str] = []
    batches: list[list[str]] = []

    class _FakeHfApi:
        def create_repo(self, repo_id: str, **_kw: Any) -> None:
            created.append(repo_id)

        def upload_folder(self, *, allow_patterns: list[str], **_kw: Any) -> Any:
            batches.append(list(allow_patterns))
            return types.SimpleNamespace(oid=f"oid-{len(batches)}")

    monkeypatch.setitem(sys.modules, "dataset_conformance", types.SimpleNamespace(require_registered_repo=lambda *_a: None))
    monkeypatch.setitem(sys.modules, "huggingface_hub", types.SimpleNamespace(HfApi=_FakeHfApi))

    monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path), "--batch", "2"])
    assert up.main() == 0
    assert created == ["tanmay-starslab/repo-a"]
    assert batches == [["1/gas.cgs1", "2/gas.cgs1"], ["3/gas.cgs1"]]
    saved = json.loads(mpath.read_text(encoding="utf-8"))
    assert len(saved) == 3 and saved["repo-a/3/gas.cgs1"]["commit"] == "oid-2"
    assert not list(tmp_path.glob("*.tmp"))

    # Second run resumes with 0 pending and no further uploads.
    batches.clear()
    monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path), "--batch", "2"])
    assert up.main() == 0
    assert batches == []
    assert "0 files pending" in capsys.readouterr().out

    # Secret redaction on fatal upload error.
    (tmp_path / "hf" / "repo-a" / "3" / "gas.cgs1.json").write_text(
        json.dumps({"bytes": 4, "sha256": "sha-3-new"}), encoding="utf-8"
    )
    monkeypatch.setenv("HF_TOKEN", "my-super-secret-hf-tok")

    class _LeakyHfApi:
        def create_repo(self, *_a: Any, **_kw: Any) -> None:
            return None

        def upload_folder(self, **_kw: Any) -> Any:
            raise RuntimeError("auth failed hf_LeakyToken123456 Bearer secret.jwt.tok my-super-secret-hf-tok")

    monkeypatch.setitem(sys.modules, "huggingface_hub", types.SimpleNamespace(HfApi=_LeakyHfApi))
    monkeypatch.setattr(sys, "argv", ["upload_hosted_cells.py", str(tmp_path)])
    assert up.main() == 1
    err = capsys.readouterr().err
    assert "hf_LeakyToken123456" not in err
    assert "secret.jwt.tok" not in err
    assert "my-super-secret-hf-tok" not in err
    assert "***REDACTED***" in err

    # Atomic manifest write failure leaves original upload_manifest.json intact.
    before = mpath.read_text(encoding="utf-8")

    def boom_replace(_src: Any, _dst: Any) -> None:
        raise OSError("rename failed")

    monkeypatch.setattr(up.os, "replace", boom_replace)
    with pytest.raises(OSError, match="rename failed"):
        up._write_json_atomic(mpath, {"broken": True})
    assert mpath.read_text(encoding="utf-8") == before
    assert not list(tmp_path.glob("*.tmp"))
