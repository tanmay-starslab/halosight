"""Converter check on tiny synthetic files (no CATS data needed)."""
import argparse
import gzip
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np
import pytest

h5py = pytest.importorskip("h5py")
SCRIPTS = Path(__file__).resolve().parents[1]
PC = 3.0856775814913673e18


def _load():
    sys.path.insert(0, str(SCRIPTS))
    spec = importlib.util.spec_from_file_location("convert_cats_ism", SCRIPTS / "convert_cats_ism.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _dens(x, y, z):
    return 1e-24 * 10.0 ** (0.02 * x + 0.05 * y - 0.03 * z)  # different slope per axis: catches transposed axes


def _args(conv, **kw):
    base = dict(object_id="cats_test", source_rel="flash/f_0020", center_pc=(0.0, 0.0, 0.0), side_pc=None, start=None, luts=conv.LUTS_DEFAULT)
    return argparse.Namespace(**{**base, **kw})


def _cells(out: Path, ncol: int) -> np.ndarray:
    n = int(np.frombuffer((out / "gas.cgs1").read_bytes(), "<u8", offset=8, count=1)[0])
    return np.frombuffer((out / "gas.cgs1").read_bytes(), "<f4", offset=72, count=ncol * n).reshape(ncol, n).astype(float)


@pytest.mark.parametrize("refine", [False, True])
def test_flash(tmp_path: Path, monkeypatch, refine: bool) -> None:
    conv = _load()
    monkeypatch.setattr(conv, "N_CUBE", 16)
    lo = [(x, y, z, 16.0, 1) for z in (-16, 0) for y in (-16, 0) for x in (-16, 0)]
    if refine:
        lo[-1] = (*lo[-1][:4], 2)
        lo += [(x, y, z, 8.0, 1) for z in (0, 8) for y in (0, 8) for x in (0, 8)]
    lo = np.array(lo, dtype=float)
    c = lo[:, None, :3] + (np.arange(8)[None, :, None] + 0.5) * lo[:, None, 3:4] / 8
    dens = _dens(c[:, None, None, :, 0], c[:, None, :, None, 1], c[:, :, None, None, 2])
    dens[lo[:, 4] == 2] = 1.0  # parent data must never be used
    src, out = tmp_path / "f_0020", tmp_path / "obj"
    with h5py.File(src, "w") as f:
        for k, v in {"dens": dens, "velx": dens * 0 + 1e5, "vely": dens * 0, "velz": dens * 0 - 3e5, "temp": dens * 1e28,
                     "magx": dens * 0 + 2e-6, "magy": dens * 0, "magz": dens * 0}.items():
            f[k] = v.astype("<f4")
        f["node type"] = lo[:, 4].astype("<i4")
        f["bounding box"] = np.stack([lo[:, :3], lo[:, :3] + lo[:, 3:4]], axis=2).astype("<f4") * np.float32(PC)
        f["real scalars"] = np.array([(b"time".ljust(80), 50 * 3.15576e13)], dtype=[("name", "S80"), ("value", "<f8")])
    man = conv.convert(src, out, _args(conv, run="hill18", side_pc=32.0))
    a = _cells(out, 15)
    np.testing.assert_allclose(a[6], _dens(*(a[:3] * 1e3)) / (1.375 * conv.M_P_G), rtol=2e-4)
    np.testing.assert_allclose((a[9] ** 3).sum() * 1e9, 32.0**3, rtol=1e-5)
    assert (a[11] == 0).all() and a[12].max() == pytest.approx(2.0) and a[5].max() == pytest.approx(-3.0)
    assert man["selection"]["time_myr"] == pytest.approx(50.0) and str(tmp_path) not in json.dumps(man)
    viz = json.loads((out / "viz" / "manifest_v2.json").read_text())
    assert viz["gas"]["levels"] == (["L0", "L1"] if refine else ["L0"])
    nh = viz["gas"]["fields"]["nH"]
    for lv, e in nh["cubes"].items():
        g = viz["levels"][lv]
        q = np.frombuffer(gzip.decompress((out / "viz" / e["gz"]["path"]).read_bytes()), np.uint8).reshape((g["n"],) * 3)
        r = -g["half_pc"] + (np.arange(g["n"]) + 0.5) * g["voxel_pc"]
        exact = np.log10(_dens(r[None, None, :], r[None, :, None], r[:, None, None]) / (1.375 * conv.M_P_G))
        got = nh["vmin"] + (q.astype(float) - 1) * (nh["vmax"] - nh["vmin"]) / 254
        assert np.abs(got - np.maximum(exact, nh["vmin"])).max() < 0.08
    with pytest.raises(ValueError):
        conv.convert(src, tmp_path / "o", _args(conv, run="hill18", side_pc=24.0))


def test_enzo_cube_is_x_first_and_isothermal(tmp_path: Path, monkeypatch) -> None:
    conv = _load()
    monkeypatch.setattr(conv, "N_UNIFORM", 8)
    e = np.arange(12) + 0.5
    dens = _dens(e[:, None, None], e[None, :, None], e[None, None, :]) / 1e-24
    src, out = tmp_path / "c_0060.h5", tmp_path / "obj"
    with h5py.File(src, "w") as f:
        f["density"] = dens
        for k in ("velocity_x", "velocity_y", "velocity_z", "Bx", "By", "Bz"):
            f[k] = np.ones_like(dens)
        for k, v in {"length": f"{12 * PC} cm", "density": "1e-24 g/cm**3", "velocity_x": "1.8e4 cm/s", "Bx": "4e-6 gauss"}.items():
            f[k + "_units"] = np.bytes_(v)
    conv.convert(src, out, _args(conv, run="collins12", source_rel="enzo/c_0060.h5", start=(2, 1, 3)))
    a = _cells(out, 15)
    np.testing.assert_allclose(a[6], _dens(*(a[:3] * 1e3 + np.array([[6.0], [5.0], [7.0]]))) / (1.4 * conv.M_H_G), rtol=2e-4)
    assert a[7].min() == a[7].max() == pytest.approx(8.963, rel=1e-3)
    t = json.loads((out / "viz" / "manifest_v2.json").read_text())["gas"]["fields"]["T"]
    assert t["vmin"] < np.log10(a[7][0]) < t["vmax"] and t["proj"]["vmin"] < t["proj"]["vmax"]
