"""Unit-conversion checks for scripts/hdf5_mmap_bridge.py on a synthetic TNG/FIRE cutout."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
pytest.importorskip("h5py")

HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent / "hdf5_mmap_bridge.py"
sys.path.insert(0, str(HERE))
import hdf5_fixture as fx  # noqa: E402

# CODATA 2018 proton mass and exact SI-2019 Boltzmann constant, in CGS.
M_P = 1.67262192369e-24
K_B = 1.380649e-16
# App-wide solar metallicity convention, applied to every code (Asplund et al. 2009, as adopted by
# Pillepich et al. 2018 for TNG). FIRE-2 papers normalise to 0.02 instead (Hopkins et al. 2018).
Z_SUN = 0.0127


def _load_bridge():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _expected(flavor: str):
    f = fx.fixture_fields()
    x_h = fx.x_h(flavor)
    a = 1.0 / (1.0 + fx.REDSHIFT)
    h = fx.HUBBLE
    pos_kpc = f["Coordinates"] * a / h
    rho_cgs = f["Density"] * fx.UNIT_MASS_G / fx.UNIT_LENGTH_CM**3 * h**2 / a**3
    mu = 4.0 / (1.0 + 3.0 * x_h + 4.0 * x_h * f["ElectronAbundance"])
    temp = (2.0 / 3.0) * f["InternalEnergy"] * fx.UNIT_VEL_CMS**2 * mu * M_P / K_B
    return {
        "pos_kpc": pos_kpc,
        "nh": rho_cgs * x_h / M_P,
        "temp": temp,
        "zsun": f["Metallicity"] / Z_SUN,
        "a": a,
        "h": h,
    }


@pytest.mark.parametrize("flavor,code_type", [("tng", 0), ("fire", 2)])
def test_bridge_converts_units(tmp_path: Path, flavor: str, code_type: int) -> None:
    path = tmp_path / f"{flavor}_cutout.hdf5"
    fx.write_fixture(str(path), flavor)
    meta, arrays, _stars, _stats = _load_bridge().load_parttype0_multifile(str(path))
    exp = _expected(flavor)

    assert meta["code_type"] == code_type
    assert meta["num_cells"] == fx.N_CELLS
    assert meta["redshift"] == pytest.approx(fx.REDSHIFT)

    # The bridge recentres and rotates, so compare displacements from cell 0 (rotation-invariant).
    pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1).astype(np.float64)
    got_d = np.linalg.norm(pos - pos[0], axis=1)
    exp_d = np.linalg.norm(exp["pos_kpc"] - exp["pos_kpc"][0], axis=1)
    np.testing.assert_allclose(got_d, exp_d, rtol=1e-5, atol=1e-4)
    # Neighbouring grid cells are 10 ckpc/h apart: 10 * a / h physical kpc.
    assert got_d[1] == pytest.approx(10.0 * exp["a"] / exp["h"], rel=1e-5)

    np.testing.assert_allclose(arrays["nh_cm3"], exp["nh"], rtol=1e-5)
    np.testing.assert_allclose(arrays["temp_k"], exp["temp"], rtol=1e-5)
    np.testing.assert_allclose(arrays["z_zsun"], exp["zsun"], rtol=1e-5)
    np.testing.assert_allclose(arrays["ne_cm3"], exp["nh"] * fx.fixture_fields()["ElectronAbundance"], rtol=1e-5)
    if flavor == "fire":
        np.testing.assert_allclose(arrays["hsml_kpc"], 5.0 * exp["a"] / exp["h"], rtol=1e-5)


def test_bridge_cli_streams_cgs1(tmp_path: Path) -> None:
    path = tmp_path / "tng_cutout.hdf5"
    fx.write_fixture(str(path), "tng")
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), str(path), "--emit-stats"],
        capture_output=True,
        check=True,
    )
    assert proc.stdout[:4] == b"CGS1"
    assert b"cells_loaded" in proc.stderr


def test_bridge_fire_without_helium_falls_back_to_default_xh(tmp_path: Path) -> None:
    # A GIZMO file with an empty He column (Metallicity[:, 1] = 0) must not get X_H = 1 - Z ~ 0.99.
    import h5py

    path = tmp_path / "fire_nohe_cutout.hdf5"
    fx.write_fixture(str(path), "fire")
    with h5py.File(path, "r+") as f:
        f["PartType0/Metallicity"][:, 1] = 0.0
    _meta, arrays, _stars, _stats = _load_bridge().load_parttype0_multifile(str(path))
    exp = _expected("tng")  # TNG expectations use X_H = XH_DEFAULT

    np.testing.assert_allclose(arrays["nh_cm3"], exp["nh"], rtol=1e-5)
    np.testing.assert_allclose(arrays["temp_k"], exp["temp"], rtol=1e-5)
    np.testing.assert_allclose(arrays["ne_cm3"], exp["nh"] * fx.fixture_fields()["ElectronAbundance"], rtol=1e-5)


def test_hdf5_bridge_strict_json_sanitizes_nan_and_inf() -> None:
    import json

    bridge = _load_bridge()
    payload = {
        "nan_val": float("nan"),
        "pos_inf": float("inf"),
        "neg_inf": float("-inf"),
        "np_nan": np.float64("nan"),
        "np_arr": np.array([1.5, np.nan, np.inf, -2.0]),
        "nested": {"ok": 42, "bad": [float("nan"), "keep"]},
    }
    raw = bridge._dumps_strict_json(payload)
    assert "NaN" not in raw
    assert "Infinity" not in raw
    parsed = json.loads(raw)
    assert parsed["nan_val"] is None
    assert parsed["pos_inf"] is None
    assert parsed["neg_inf"] is None
    assert parsed["np_nan"] is None
    assert parsed["np_arr"] == [1.5, None, None, -2.0]
    assert parsed["nested"] == {"ok": 42, "bad": [None, "keep"]}
