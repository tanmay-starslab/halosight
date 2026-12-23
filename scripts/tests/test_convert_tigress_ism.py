"""Converter check on a tiny synthetic Athena VTK file (no TIGRESS data needed)."""
import gzip
import importlib.util
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
CGS1_HEADER = struct.Struct("<4sIQddddddII")


def _load():
    sys.path.insert(0, str(SCRIPTS))
    spec = importlib.util.spec_from_file_location("convert_tigress_ism", SCRIPTS / "convert_tigress_ism.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write_vtk(path: Path, n: int, dx: float, fields: dict) -> None:
    with open(path, "wb") as f:
        f.write(b"# vtk DataFile Version 3.0\nPRIMITIVE vars at time= 3.000002e+02, level= 0, domain= 0\nBINARY\n")
        f.write(b"DATASET STRUCTURED_POINTS\n")
        f.write(f"DIMENSIONS {n + 1} {n + 1} {n + 1}\nORIGIN {-n * dx / 2:e} {-n * dx / 2:e} {-n * dx / 2:e}\n".encode())
        f.write(f"SPACING {dx:e} {dx:e} {dx:e}\nCELL_DATA {n ** 3}\n".encode())
        for name, arr in fields.items():
            if arr.ndim == 3:
                f.write(f"SCALARS {name} float\nLOOKUP_TABLE default\n".encode())
            else:
                f.write(f"VECTORS {name} float\n".encode())
            f.write(arr.astype(">f4").tobytes())
            f.write(b"\n")


@pytest.mark.parametrize("kind", ["MHD", "MHD_PI"])
def test_convert_cutout(tmp_path: Path, kind: str) -> None:
    conv = _load()
    n, dx, nc = 8, 4.0, 4
    rng = np.random.default_rng(7)
    rho = 10.0 ** rng.uniform(-3, 2, (n, n, n))  # [k, j, i]
    prs = rho * 10.0 ** rng.uniform(-1, 4, (n, n, n))
    vel = rng.normal(0, 300.0, (n, n, n, 3))
    bcc = rng.normal(0, 5.0, (n, n, n, 3))
    fields = {"density": rho, "velocity": vel, "pressure": prs, "cell_centered_B": bcc}
    if kind == "MHD":
        fields["gravitational_potential"] = rho * 0
        for i in range(3):
            fields[f"specific_scalar[{i}]"] = rho * 0 + 0.02
    else:
        xhi = rng.uniform(0, 1, (n, n, n))
        fields["specific_scalar[0]"] = xhi
    src = tmp_path / kind
    src.mkdir()
    vtk = src / "R8_4pc.0300.vtk"
    _write_vtk(vtk, n, dx, fields)
    cool = tmp_path / "coolftn.txt"
    t1_tab = 10.0 ** np.linspace(1, 9, 81)
    mu_tab = np.linspace(1.295, 0.618, 81)
    np.savetxt(cool, np.c_[t1_tab * 0, t1_tab * 0, mu_tab * t1_tab, t1_tab])
    out = tmp_path / "obj"
    m = conv.convert(vtk, out, "tigress_test", cool, ncell=nc, center_pc=(8.0, 0.0, -8.0))

    data = (out / "gas.cgs1").read_bytes()
    magic, ver, num, z, box, cx, cy, cz, rvir, code_id, flags = CGS1_HEADER.unpack(data[: CGS1_HEADER.size])
    ncol = 15 + (kind == "MHD_PI")
    assert (magic, ver, num, code_id) == (b"CGS1", 4, nc**3, 5)
    assert box == pytest.approx(nc * dx * 1e-3) and rvir == pytest.approx(nc * dx * 5e-4)
    assert flags == (1 << 10) | (1 << 11) | 1 | ((1 << 1) if kind == "MHD_PI" else 0)
    cols = np.frombuffer(data, "<f4", ncol * num, CGS1_HEADER.size).reshape(ncol, num)
    sl = (slice(0, 4), slice(2, 6), slice(4, 8))  # k, j, i of the cutout centred at (8, 0, -8) pc
    centres = (np.arange(nc) + 0.5 - nc / 2) * dx * 1e-3
    np.testing.assert_allclose(cols[0].reshape(nc, nc, nc)[0, 0], centres, rtol=1e-6)  # x is fastest
    np.testing.assert_allclose(cols[2].reshape(nc, nc, nc)[:, 0, 0], centres, rtol=1e-6)
    np.testing.assert_allclose(cols[3], vel[sl][..., 0].reshape(-1), rtol=1e-6)
    np.testing.assert_allclose(cols[6], rho[sl].reshape(-1), rtol=1e-6)
    np.testing.assert_allclose(cols[10], rho[sl].reshape(-1) * conv.MSUN_PER_NH_PC3 * dx**3, rtol=1e-6)
    assert conv.MSUN_PER_NH_PC3 == pytest.approx(0.03529, rel=2e-3)  # astro-tigress mass unit, Msun
    assert conv.UG_PER_CODE_B == pytest.approx(0.5476, rel=2e-3)
    t1 = (prs[sl] / rho[sl]).reshape(-1) * conv.T1_PER_P_OVER_RHO
    np.testing.assert_allclose(cols[7], np.interp(t1, t1_tab, mu_tab * t1_tab), rtol=2e-3)
    np.testing.assert_allclose(cols[8], 1.0)
    np.testing.assert_allclose(cols[9], dx * 1e-3)
    np.testing.assert_allclose(cols[12], bcc[sl][..., 0].reshape(-1) * conv.UG_PER_CODE_B, rtol=1e-6)
    if kind == "MHD_PI":
        np.testing.assert_allclose(cols[11], xhi[sl].reshape(-1), rtol=1e-6)
        np.testing.assert_allclose(cols[15], (rho[sl] * (1 - xhi[sl])).reshape(-1), rtol=1e-5, atol=1e-9)
    else:
        assert not cols[11].any()
    assert m["summary_stats"]["total_mass_msun"] == pytest.approx(float(cols[10].astype(np.float64).sum()))

    viz = json.loads((out / "viz" / "manifest_v2.json").read_text())
    assert viz["gas"]["levels"] == ["L0"] and viz["levels"]["L0"]["n"] == nc
    nh = viz["gas"]["fields"]["nH"]
    c = nh["cubes"]["L0"]
    q = np.frombuffer(gzip.decompress((out / "viz" / c["gz"]["path"]).read_bytes()), np.uint8)
    dec = nh["vmin"] + (q.astype(float) - 1) * (nh["vmax"] - nh["vmin"]) / 254
    want = np.clip(np.log10(cols[6].astype(float)), nh["vmin"], nh["vmax"])
    assert np.abs(dec - want).max() <= 0.5 * (nh["vmax"] - nh["vmin"]) / 254 + 1e-6
    assert abs(c["deposit"]["mass_rel_err_raw"]) < 1e-6
    assert viz["gas"]["fields"]["vx"]["cubes"]["L0"]["stats"]["frac_clipped"] > 0  # |v| > 200 km/s is clipped, not fatal


def test_rejects_off_grid_cutout(tmp_path: Path) -> None:
    conv = _load()
    a = np.ones((4, 4, 4))
    (tmp_path / "MHD").mkdir()
    vtk = tmp_path / "MHD" / "R8_4pc.0300.vtk"
    _write_vtk(vtk, 4, 4.0, {"density": a, "velocity": np.zeros((4, 4, 4, 3)), "pressure": a,
                             "cell_centered_B": np.zeros((4, 4, 4, 3))})
    with pytest.raises(ValueError, match="off the cell faces"):
        conv.convert(vtk, tmp_path / "o", "tigress_test", tmp_path / "none.txt", ncell=2, center_pc=(1.0, 0.0, 0.0))
