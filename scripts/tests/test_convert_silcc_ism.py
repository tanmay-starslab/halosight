"""Converter check on a tiny synthetic FLASH AMR file (no SILCC data needed)."""
import gzip
import importlib.util
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

h5py = pytest.importorskip("h5py")
SCRIPTS = Path(__file__).resolve().parents[1]
CGS1_HEADER = struct.Struct("<4sIQddddddII")
PC = 3.0856775814913673e18


def _load():
    sys.path.insert(0, str(SCRIPTS))
    spec = importlib.util.spec_from_file_location("convert_silcc_ism", SCRIPTS / "convert_silcc_ism.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _dens(x, y, z):
    return 1e-24 * 10.0 ** (0.02 * x + 0.05 * y - 0.03 * z)  # different slope per axis: catches transposed axes


def _write(path: Path, refine: bool, magnetic: bool) -> None:
    """2^3 blocks of 16 pc; with `refine`, the last one is a parent of eight 8 pc leaf blocks."""
    lo = [(x, y, z, 16.0, 1) for z in (-16, 0) for y in (-16, 0) for x in (-16, 0)]
    if refine:
        lo[-1] = (*lo[-1][:4], 2)
        lo += [(x, y, z, 8.0, 1) for z in (0, 8) for y in (0, 8) for x in (0, 8)]
    lo = np.array(lo, dtype=float)
    c = lo[:, None, :3] + (np.arange(8)[None, :, None] + 0.5) * lo[:, None, 3:4] / 8
    dens = _dens(c[:, None, None, :, 0], c[:, None, :, None, 1], c[:, :, None, None, 2])
    dens[lo[:, 4] == 2] = 1.0  # parent data must never be used
    one = np.ones_like(dens)
    fields = {"dens": dens, "temp": 1e4 * (dens / 1e-24), "velx": 1e5 * one, "vely": -2e5 * one, "velz": 3e7 * one, "pres": one,
              "magx": 6e-6 * (dens / 1e-24) * magnetic, "magy": 0 * one, "magz": 0 * one,
              "iha ": 0.5 * one, "ihp ": 0.0 * one, "ih2 ": 0.498 * one, "icp ": 0.002 * one}
    fields["iha "][0], fields["ihp "][0] = 0.0, 0.5
    par = {"ch_abundhe": 0.1, "ch_abundc": 1.4e-4, "ch_abundsi": 1.5e-5, "ch_z_atom": 0.02, "ch_g0": 1.7}
    dt = [("name", "S80"), ("value", "<f8")]
    with h5py.File(path, "w") as f:
        for k, v in fields.items():
            f[k] = v.astype("<f4")
        f["node type"] = lo[:, 4].astype("<i4")
        f["bounding box"] = np.stack([lo[:, :3], lo[:, :3] + lo[:, 3:4]], axis=2).astype("<f4") * np.float32(PC)
        f["real runtime parameters"] = np.array([(k.ljust(80).encode(), v) for k, v in par.items()], dtype=dt)
        f["real scalars"] = np.array([(b"time".ljust(80), 50 * 3.15576e13)], dtype=dt)


@pytest.mark.parametrize("refine,magnetic", [(False, True), (True, False)])
def test_convert(tmp_path: Path, refine: bool, magnetic: bool) -> None:
    conv = _load()
    src, out = tmp_path / "SILCC_hdf5_plt_cnt_0500", tmp_path / "obj"
    _write(src, refine, magnetic)
    man = conv.convert(src, out, "silcc_test", "DR01/S10-KS-rand/SILCC_hdf5_plt_cnt_0500", side_pc=32.0)
    raw = (out / "gas.cgs1").read_bytes()
    magic, ver, n, _z, box, *_c, rvir, code, flags = CGS1_HEADER.unpack(raw[:CGS1_HEADER.size])
    assert (magic, ver, n, code) == (b"CGS1", 4, (15 if refine else 8) * 512, 5)
    assert box == pytest.approx(0.032, rel=1e-5) and bool(flags & conv._bridge.CGS1_FLAG_BFIELD) == magnetic
    c = np.frombuffer(raw, "<f4", offset=CGS1_HEADER.size, count=12 * n).reshape(12, n).astype(float)
    want = _dens(*(c[:3] * 1e3)) / (1.4 * conv.M_H_G)
    np.testing.assert_allclose(c[6], want, rtol=2e-4)
    np.testing.assert_allclose((c[9] ** 3).sum() * 1e9, 32.0**3, rtol=1e-5)
    np.testing.assert_allclose(c[8], 0.02, rtol=1e-6)
    assert c[5].max() == pytest.approx(300.0) and c[11].min() == pytest.approx(1e-20) and c[11].max() == pytest.approx(0.5 / 0.998)
    viz = json.loads((out / "viz" / "manifest_v2.json").read_text())
    assert viz["gas"]["levels"] == (["L0", "L1"] if refine else ["L0"]) and ("Bmag" in viz["gas"]["fields"]) == magnetic
    nh = viz["gas"]["fields"]["nH"]
    for lv, e in nh["cubes"].items():
        g = viz["levels"][lv]
        q = np.frombuffer(gzip.decompress((out / "viz" / e["gz"]["path"]).read_bytes()), np.uint8).reshape((g["n"],) * 3)
        a = (-g["half_pc"] + (np.arange(g["n"]) + 0.5) * g["voxel_pc"])
        got = nh["vmin"] + (q.astype(float) - 1) * (nh["vmax"] - nh["vmin"]) / 254
        exact = np.log10(_dens(a[None, None, :], a[None, :, None], a[:, None, None]) / (1.4 * conv.M_H_G))
        assert np.abs(got - np.maximum(exact, nh["vmin"])).max() < 0.08  # half a coarse cell of gradient, plus one u8 step
    assert abs(nh["cubes"]["L0"]["deposit"]["mass_rel_err_raw"]) < 1e-6
    assert str(tmp_path) not in json.dumps(man)


def test_rejects_cutout_off_block_edges(tmp_path: Path) -> None:
    conv = _load()
    src = tmp_path / "f"
    _write(src, False, False)
    with pytest.raises(ValueError):
        conv.convert(src, tmp_path / "o", "silcc_test", "DR01/r/SILCC_hdf5_plt_cnt_0500", side_pc=24.0)
