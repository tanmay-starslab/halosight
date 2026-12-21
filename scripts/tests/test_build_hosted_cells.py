"""scripts/build_hosted_cells.py: bridge-frame cells are re-expressed in the viz-pack frame."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")

SCRIPT = Path(__file__).resolve().parent.parent / "build_hosted_cells.py"


@pytest.fixture(scope="module")
def bhc():
    spec = importlib.util.spec_from_file_location("build_hosted_cells", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _rot(seed):
    q, _ = np.linalg.qr(np.random.default_rng(seed).normal(size=(3, 3)))
    return q * np.sign(np.linalg.det(q))


def _case(center):
    rng = np.random.default_rng(1)
    x_box = center + rng.normal(scale=100.0, size=(50, 3))
    v_box = rng.normal(scale=200.0, size=(50, 3))
    b, r = _rot(2), _rot(3)
    loc, vloc = (x_box - center) @ b.T, v_box @ b.T
    arrays = {k: loc[:, i].astype("<f4") for i, k in enumerate(("x_kpc", "y_kpc", "z_kpc"))}
    arrays |= {k: vloc[:, i].astype("<f4") for i, k in enumerate(("vx_kms", "vy_kms", "vz_kms"))}
    meta = {"center_kpc": tuple(center), "file_to_local_basis": b.tolist(), "rvir_kpc": 999.0, "box_size_kpc": 1199.7}
    return meta, arrays, r, (x_box - center) @ r.T, v_box @ r.T


def test_cells_land_in_viz_frame(bhc):
    center = np.array([41686.4, 29121.3, 6969.3])
    meta, arrays, r, want_x, want_v = _case(center)
    bhc.to_viz_frame(meta, arrays, r.tolist(), center.tolist(), 246.35, 400.0)
    got_x = np.stack([arrays[k] for k in ("x_kpc", "y_kpc", "z_kpc")], axis=1)
    got_v = np.stack([arrays[k] for k in ("vx_kms", "vy_kms", "vz_kms")], axis=1)
    np.testing.assert_allclose(got_x, want_x, atol=1e-3)
    np.testing.assert_allclose(got_v, want_v, atol=1e-3)
    np.testing.assert_allclose(np.asarray(meta["file_to_local_basis"]), r)
    assert meta["rvir_kpc"] == 246.35
    assert meta["box_size_kpc"] == 800.0


def test_stars_black_holes_and_bfield_rotate_with_gas(bhc):
    center = np.array([41686.4, 29121.3, 6969.3])
    meta, arrays, r, want_x, want_v = _case(center)
    xyz, vxyz, bxyz = bhc.VECTOR_KEYS
    stars = {k: arrays[k].copy() for k in (*xyz, *vxyz)}
    arrays["_black_holes"] = {k: arrays[k][:3].copy() for k in (*xyz, *vxyz)}
    arrays |= {b: arrays[v].copy() for b, v in zip(bxyz, vxyz)}
    bhc.to_viz_frame(meta, arrays, r.tolist(), center.tolist(), 246.35, 400.0, stars=stars)
    for block, n in ((stars, 50), (arrays["_black_holes"], 3)):
        np.testing.assert_allclose(np.stack([block[k] for k in xyz], axis=1), want_x[:n], atol=1e-3)
        np.testing.assert_allclose(np.stack([block[k] for k in vxyz], axis=1), want_v[:n], atol=1e-3)
    np.testing.assert_allclose(np.stack([arrays[k] for k in bxyz], axis=1), want_v, atol=1e-3)


def test_centre_mismatch_is_refused(bhc):
    center = np.array([100.0, 200.0, 300.0])
    meta, arrays, r, _, _ = _case(center)
    with pytest.raises(ValueError, match="centre"):
        bhc.to_viz_frame(meta, arrays, r.tolist(), (center + 1.0).tolist(), 246.35, 400.0)


def test_refuses_mass_rescaled_fire2_subsample(bhc, tmp_path):
    sub = tmp_path / "fire2_server_gal" / "m12i" / "cutout_slim_R400.hdf5"
    with pytest.raises(ValueError, match="mass-rescaled FIRE-2 subsample"):
        bhc.build(str(sub), str(tmp_path / "m.json"), str(tmp_path / "gas.cgs1"))

def test_velocities_relative_to_subhalo_vel(bhc):
    center = np.array([41686.4, 29121.3, 6969.3])
    meta, arrays, r, want_x, _ = _case(center)
    b = np.asarray(meta["file_to_local_basis"])
    v_sys, v_sub = np.array([10.0, -20.0, 30.0]), np.array([85.6, -84.1, 45.0])
    # _case stores v_local = B v_box, i.e. v_box = v_local rotated back, with v_sys already removed.
    v_box = np.stack([arrays[k] for k in ("vx_kms", "vy_kms", "vz_kms")], axis=1) @ b + v_sys
    meta["v_sys_box_kms"] = tuple(v_sys)
    bhc.to_viz_frame(meta, arrays, r.tolist(), center.tolist(), 246.35, 400.0, subhalo_vel_kms=v_sub)
    got = np.stack([arrays[k] for k in ("vx_kms", "vy_kms", "vz_kms")], axis=1)
    np.testing.assert_allclose(got, (v_box - v_sub) @ r.T, atol=1e-3)


def test_gas_only_refuses_fire2_subsample(bhc, tmp_path):
    sub = tmp_path / "fire2_server_gal" / "m12i" / "cutout_slim_R400.hdf5"
    with pytest.raises(ValueError, match="mass-rescaled FIRE-2 subsample"):
        bhc.build_gas_only(str(sub), str(tmp_path / "galaxy.json"), str(tmp_path / "gas.cgs1"))


@pytest.mark.parametrize("off_kpc", [0.005, 0.05])
def test_centre_offset_is_applied_to_positions_only(bhc, off_kpc):
    c_viz = np.array([41686.4, 29121.3, 6969.3])
    c_bridge = c_viz + off_kpc * np.array([1.0, -0.6, 0.8])
    meta, arrays, r, _, want_v = _case(c_bridge)
    x_box = c_bridge + np.stack([arrays[k] for k in ("x_kpc", "y_kpc", "z_kpc")], axis=1) @ np.asarray(meta["file_to_local_basis"])
    xyz, vxyz, bxyz = bhc.VECTOR_KEYS
    arrays |= {b: arrays[v].copy() for b, v in zip(bxyz, vxyz)}
    stars = {k: arrays[k].copy() for k in (*xyz, *vxyz)}
    arrays["_black_holes"] = {k: arrays[k][:3].copy() for k in (*xyz, *vxyz)}
    bhc.to_viz_frame(meta, arrays, r.tolist(), c_viz.tolist(), 246.35, 400.0, stars=stars)
    np.testing.assert_allclose(np.stack([arrays[k] for k in xyz], axis=1), (x_box - c_viz) @ r.T, atol=1e-3)
    for blk, n in ((stars, 50), (arrays["_black_holes"], 3)):  # same shift for stars and BHs
        np.testing.assert_allclose(np.stack([blk[k] for k in xyz], axis=1), ((x_box - c_viz) @ r.T)[:n], atol=1e-3)
    np.testing.assert_allclose(np.stack([arrays[k] for k in vxyz], axis=1), want_v, atol=1e-3)
    np.testing.assert_allclose(np.stack([arrays[k] for k in bxyz], axis=1), want_v, atol=1e-3)
    np.testing.assert_allclose(meta["center_offset_kpc"], c_bridge - c_viz, atol=1e-9)


def test_two_kpc_centre_offset_is_still_refused(bhc):
    center = np.array([100.0, 200.0, 300.0])
    meta, arrays, r, _, _ = _case(center)
    with pytest.raises(ValueError, match="centre"):
        bhc.to_viz_frame(meta, arrays, r.tolist(), (center + [2.0, 0, 0]).tolist(), 246.35, 400.0)


def test_non_3x3_or_non_finite_rows_and_centres_refused(bhc):
    center = np.array([100.0, 200.0, 300.0])
    meta, arrays, r, _, _ = _case(center)
    # (3, 4) matrix with orthonormal rows satisfies rows @ rows.T == eye(3) yet is not a 3D frame.
    rect = np.hstack([np.eye(3), np.zeros((3, 1))])
    with pytest.raises(ValueError, match="orthonormal"):
        bhc.to_viz_frame(meta, arrays, rect.tolist(), center.tolist(), 246.35, 400.0)
    with pytest.raises(ValueError, match="orthonormal"):
        bhc.to_viz_frame(meta, arrays, np.eye(2).tolist(), center.tolist(), 246.35, 400.0)
    with pytest.raises(ValueError, match="centre"):
        bhc.to_viz_frame(meta, arrays, r.tolist(), [float("nan"), 200.0, 300.0], 246.35, 400.0)
    with pytest.raises(ValueError, match="shape"):
        bhc.to_viz_frame(meta, arrays, r.tolist(), [100.0, 200.0], 246.35, 400.0)
    meta_bad_basis = dict(meta, file_to_local_basis=np.full((3, 3), np.nan).tolist())
    with pytest.raises(ValueError, match="file_to_local_basis"):
        bhc.to_viz_frame(meta_bad_basis, arrays, r.tolist(), center.tolist(), 246.35, 400.0)
    meta_bad_vsys = dict(meta, v_sys_box_kms=(float("nan"), 0.0, 0.0))
    with pytest.raises(ValueError, match="velocity"):
        bhc.to_viz_frame(meta_bad_vsys, arrays, r.tolist(), center.tolist(), 246.35, 400.0, subhalo_vel_kms=[0.0, 0.0, 0.0])


def test_empty_arrays_rotate_cleanly(bhc):
    center = np.array([10.0, 20.0, 30.0])
    r = _rot(7)
    meta = {
        "center_kpc": tuple(center),
        "file_to_local_basis": _rot(5).tolist(),
        "v_sys_box_kms": (0.0, 0.0, 0.0),
        "rvir_kpc": 0.0,
        "box_size_kpc": 0.0,
    }
    empty = np.array([], dtype="<f4")
    arrays = {k: empty.copy() for keys in bhc.VECTOR_KEYS for k in keys}
    stars = {k: empty.copy() for k in (*bhc.VECTOR_KEYS[0], *bhc.VECTOR_KEYS[1])}
    bhc.to_viz_frame(meta, arrays, r.tolist(), center.tolist(), 150.0, 400.0, stars=stars, subhalo_vel_kms=[1.0, 2.0, 3.0])
    for block in (arrays, stars):
        for k, v in block.items():
            assert v.shape == (0,) and v.dtype == np.dtype("<f4")
    assert meta["rvir_kpc"] == 150.0
    assert meta["box_size_kpc"] == 800.0


def test_refuse_subsample_by_count_and_frame_from_galaxy_missing_keys(bhc):
    with pytest.raises(ValueError, match="6000000"):
        bhc.refuse_subsample("/native/fire2/m12i/cutout_slim_R400.hdf5", bhc.SUBSAMPLE_CELLS)
    bhc.refuse_subsample("/native/tng50/488530/cutout_slim_R400.hdf5", bhc.SUBSAMPLE_CELLS)
    bhc.refuse_subsample("/native/fire2/m12i/cutout_slim_R400.hdf5", bhc.SUBSAMPLE_CELLS + 1)

    with pytest.raises(KeyError):
        bhc.frame_from_galaxy({"xhat": [1, 0, 0]})
    fr = bhc.frame_from_galaxy(
        {"xhat": [1, 0, 0], "yhat": [0, 1, 0], "Lhat": [0, 0, 1], "center_kpc": [0, 0, 0], "R200c_kpc": 200.0}
    )
    assert fr["subhalo_vel"] is None


def test_build_gas_only_rejects_missing_elements_and_corrupt_galaxy_json(bhc, tmp_path, monkeypatch):
    import json
    import types

    fake_br = types.SimpleNamespace(
        CGS1_ELEMENT_KEYS=("elem_c_frac",),
        load_parttype0_multifile=lambda _p: ({"num_cells": 1}, {}, None, {}),
        write_cgs1=lambda *_a, **_kw: None,
    )
    monkeypatch.setattr(bhc, "load_bridge", lambda: fake_br)
    with pytest.raises(ValueError, match="GFM_Metals"):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(tmp_path / "galaxy.json"), str(tmp_path / "out.cgs1"))

    fake_br.load_parttype0_multifile = lambda _p: ({"num_cells": 1}, {"elem_c_frac": np.ones(1), "elem_h_frac": np.ones(1)}, None, {})
    gal = tmp_path / "galaxy.json"
    gal.write_text("")
    with pytest.raises(json.JSONDecodeError):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(gal), str(tmp_path / "out.cgs1"))
    gal.write_text(
        json.dumps({"xhat": [1, 0, 0], "yhat": [0, 1, 0], "Lhat": [0, 0, 1], "center_kpc": [0, 0, 0], "R200c_kpc": 200.0})
    )
    with pytest.raises(ValueError, match="SubhaloVel_kms"):
        bhc.build_gas_only(str(tmp_path / "cutout.hdf5"), str(gal), str(tmp_path / "out.cgs1"))
