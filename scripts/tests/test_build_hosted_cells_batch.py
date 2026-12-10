"""scripts/build_hosted_cells_batch.py: verify() accepts a good gas bundle and rejects bad ones."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
SCRIPTS = Path(__file__).resolve().parent.parent


def _load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write(tmp_path, code=0, shift=0.0, far_cell=None):
    br, batch = _load("hdf5_mmap_bridge"), _load("build_hosted_cells_batch")
    rows = np.array([[0, 1, 0], [0, 0, 1], [1, 0, 0]], dtype=float)  # a proper rotation
    gal = {"center_kpc": [100.0, 200.0, 300.0], "xhat": rows[0].tolist(), "yhat": rows[1].tolist(), "Lhat": rows[2].tolist()}
    rng = np.random.default_rng(0)
    n = 500
    pos = rng.uniform(-350, 350, size=(3, n)) + shift
    if far_cell:  # one coarse cell: centre far out along box -z, large hsml (slim keeps r - hsml < 400)
        pos *= np.minimum(1.0, 350.0 / np.linalg.norm(pos, axis=0))  # the rest inside a sphere
        pos[:, 0] = [0.0, 0.0, -far_cell[0]]
    f4 = lambda a: np.ascontiguousarray(a, dtype="<f4")  # noqa: E731
    arrays = {k: f4(pos[i]) for i, k in enumerate(("x_kpc", "y_kpc", "z_kpc"))}
    for k in ("vx_kms", "vy_kms", "vz_kms"):
        arrays[k] = f4(rng.normal(size=n))
    for k in ("nh_cm3", "temp_k", "z_zsun", "hsml_kpc", "mass_msun", "x_hi", *br.CGS1_ELEMENT_KEYS, "elem_h_frac"):
        arrays[k] = f4(np.full(n, 0.5))
    if far_cell:
        arrays["hsml_kpc"][0] = far_cell[1]
    meta = {
        "num_cells": n, "redshift": 0.0, "box_size_kpc": 800.0, "center_kpc": tuple(gal["center_kpc"]), "rvir_kpc": 200.0,
        "code_type": code, "xhat": (1.0, 0, 0), "yhat": (0, 1.0, 0), "lhat": (0, 0, 1.0), "cosmology": None,
        "vsys_kms": (0.0, 0.0, 0.0), "file_to_local_basis": rows.tolist(),
    }
    gas = tmp_path / "gas.cgs1"
    with open(gas, "wb") as f:
        br.write_cgs1(f, meta, arrays, None)
    (tmp_path / "galaxy.json").write_text(json.dumps(gal))
    return batch, str(gas), str(tmp_path / "galaxy.json")


def test_good_bundle_passes(tmp_path):
    batch, gas, gal = _write(tmp_path)
    rec = batch.verify(gas, gal)
    assert rec["cells"] == 500 and len(rec["sha256"]) == 64


def test_synthetic_refused(tmp_path):
    batch, gas, gal = _write(tmp_path, code=9)
    with pytest.raises(AssertionError, match="Synthetic"):
        batch.verify(gas, gal)


def test_off_centre_cells_refused(tmp_path):
    batch, gas, gal = _write(tmp_path, shift=300.0)
    with pytest.raises(AssertionError, match="outside the cutout"):
        batch.verify(gas, gal)


def test_wrong_frame_refused(tmp_path):
    batch, gas, gal = _write(tmp_path)
    g = json.loads(Path(gal).read_text())
    g["xhat"], g["yhat"] = g["yhat"], g["xhat"]
    Path(gal).write_text(json.dumps(g))
    with pytest.raises(AssertionError, match="file_to_local_basis"):
        batch.verify(gas, gal)


def test_far_coarse_cell_reaching_the_sphere_passes(tmp_path):
    batch, gas, gal = _write(tmp_path, far_cell=(539.0, 140.0))  # Illustris-1 347255
    assert batch.verify(gas, gal)["max_r_kpc"] > 530


def test_far_small_cell_refused(tmp_path):
    batch, gas, gal = _write(tmp_path, far_cell=(539.0, 5.0))
    with pytest.raises(AssertionError, match="outside the cutout"):
        batch.verify(gas, gal)
