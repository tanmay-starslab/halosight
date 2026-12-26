"""Slimmed cutouts and the radius-crop centre in scripts/hdf5_mmap_bridge.py.

- Slimmed FIRE-2 and SIMBA cutouts carry TNG field names (GFM_*); the code must come from
  CutoutInfo.Selection["source"] (or Header SimulationName), not from the field names.
- With a radius and no centre, the crop centres on the densest clump found over every cell with a
  periodic shrinking sphere, not on a mean of a partial sample that can fall between two clumps.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

BRIDGE = Path(__file__).resolve().parent.parent / "hdf5_mmap_bridge.py"
TNG_FIELDS = ("GFM_Metallicity", "GFM_Metals", "ElectronAbundance", "NeutralHydrogenAbundance")


@pytest.fixture(scope="module")
def br():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write(path: Path, coords, box: float, rho=None, source=None, header_extra=None, fields=TNG_FIELDS):
    """Physical-unit file (z = 0, h = 1, kpc / 1e10 Msun / km/s) in the slim TNG schema."""
    n = coords.shape[0]
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        for k, v in {
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 1.0,
            "BoxSize": box,
            "ComovingIntegrationOn": 0,
            "UnitLength_in_cm": 3.085678e21,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
            "NumPart_ThisFile": np.array([n, 0, 0, 0, 0, 0], dtype=np.int64),
            "NumPart_Total": np.array([n, 0, 0, 0, 0, 0], dtype=np.int64),
            "MassTable": np.zeros(6),
            **(header_extra or {}),
        }.items():
            hdr.attrs[k] = v
        if source is not None:
            f.create_group("CutoutInfo").attrs["Selection"] = json.dumps({"type": "sphere", "source": source})
        g = f.create_group("PartType0")
        g.create_dataset("Coordinates", data=coords)
        g.create_dataset("Density", data=np.full(n, 1e-6) if rho is None else rho)
        g.create_dataset("InternalEnergy", data=np.full(n, 100.0))
        g.create_dataset("Masses", data=np.full(n, 1e-5))
        for name in fields:
            shape = (n, 10) if name == "GFM_Metals" else (n,)
            g.create_dataset(name, data=np.zeros(shape, dtype=np.float32))


@pytest.mark.parametrize(
    ("source", "header_extra", "code"),
    [
        ("FIRE-2 m12i_res7100 snapshot 600", None, "GIZMO/FIRE-2"),
        ("SIMBA m100n1024 snapshot 151 (z=0)", None, "SIMBA"),
        ("TNG50-1 snapshot 99", None, "AREPO/TNG"),
        (None, None, "AREPO/TNG"),
        (None, {"SimulationName": "FIRE-2"}, "GIZMO/FIRE-2"),
        ("campfire test run", None, "AREPO/TNG"),
    ],
)
def test_slim_cutout_code_comes_from_provenance_not_field_names(br, tmp_path: Path, source, header_extra, code):
    # The directory name is a FIRE token on purpose: only file attributes may decide the code.
    d = tmp_path / "FIRE_FINESST"
    d.mkdir()
    path = d / "cutout_slim_R400.hdf5"
    _write(path, np.zeros((10, 3)), 100.0, source=source, header_extra=header_extra)
    with h5py.File(path, "r") as f:
        assert br.detect_sim_code(f, str(path))[0] == code
    manifest = br.inspect_path(str(path))
    assert manifest["sim_code"] == code
    assert manifest["cutout_source"] == (source or "").lower()
    assert manifest["simulation_name"] == (header_extra or {}).get("SimulationName", "")


def _two_clumps(box: float):
    """Dense clump of 3000 cells straddling the periodic x edge at (0, 50, 50), and a weaker clump of
    2000 cells at (50, 50, 50), on top of 20000 diffuse cells. The densest cells sit in the main clump."""
    rng = np.random.default_rng(7)
    main = rng.normal(0.0, 1.0, (3000, 3)) + [0.0, 50.0, 50.0]
    second = rng.normal(0.0, 1.0, (2000, 3)) + [50.0, 50.0, 50.0]
    bg = rng.uniform(0.0, box, (20000, 3))
    coords = np.remainder(np.vstack([main, second, bg]), box)
    rho = np.concatenate([np.full(3000, 1e-2), np.full(2000, 5e-3), np.full(20000, 1e-7)])
    return coords, rho * rng.uniform(0.9, 1.1, rho.size)


def test_shrinking_sphere_picks_the_heavier_clump_across_the_periodic_edge(br) -> None:
    coords, rho = _two_clumps(100.0)
    top = np.argsort(rho)[-5000:]
    c = br._shrinking_sphere_center(coords[top], np.ones(top.size), coords[top[-1]], 100.0)
    d = br._periodic_diff(c[None, :], np.array([0.0, 50.0, 50.0]), 100.0)[0]
    assert np.linalg.norm(d) < 1.0, c


def test_radius_crop_without_centre_lands_on_the_densest_clump(br, tmp_path: Path) -> None:
    box = 100.0
    coords, rho = _two_clumps(box)
    path = tmp_path / "two_clumps.hdf5"
    _write(path, coords, box, rho=rho, source="FIRE-2 synthetic")
    meta, arrays, _s, stats = br.load_parttype0_multifile(str(path), radius_kpc=10.0)
    d = br._periodic_diff(np.asarray(meta["center_kpc"])[None, :], np.array([0.0, 50.0, 50.0]), box)[0]
    assert np.linalg.norm(d) < 1.0, meta["center_kpc"]
    # The crop keeps the main clump (3000 cells, sigma 1 kpc) and none of the second one.
    assert stats["cropped_by_radius"]
    assert 3000 <= arrays["x_kpc"].size < 3000 + 200


def test_shrinking_sphere_handles_degenerate_input(br) -> None:
    pts = np.zeros((50, 3)) + 5.0
    np.testing.assert_allclose(br._shrinking_sphere_center(pts, np.ones(50), pts[0], 10.0), [5.0, 5.0, 5.0])
    np.testing.assert_allclose(br._shrinking_sphere_center(pts, np.zeros(50), [1.0, 2.0, 3.0], 0.0), [1.0, 2.0, 3.0])


@pytest.mark.parametrize(
    ("header_extra", "with_cutout_info_group"),
    [
        ({"CutoutID": 12345}, False),
        ({"CutoutType": "sphere"}, False),
        (None, True),
    ],
)
def test_cutout_completeness_warnings_suppressed_by_header_or_group(
    br, tmp_path: Path, header_extra, with_cutout_info_group: bool
) -> None:
    """Cutouts flagged by CutoutID, CutoutType, or CutoutInfo (without Selection/filename) suppress incomplete warnings."""
    path = tmp_path / "subhalo_12345.hdf5"
    extra = {
        "NumFilesPerSnapshot": 8,
        "NumPart_Total": np.array([10000, 0, 0, 0, 0, 0], dtype=np.int64),
        **(header_extra or {}),
    }
    _write(path, np.zeros((10, 3)), 100.0, source=None, header_extra=extra)
    if with_cutout_info_group:
        with h5py.File(path, "a") as f:
            f.create_group("CutoutInfo")
    manifest = br.inspect_path(str(path))
    assert manifest["is_cutout"] is True
    _meta, _arrays, _stars, stats = br.load_parttype0_multifile(str(path))
    joined = "\n".join(stats["unit_warnings"])
    assert "incomplete" not in joined, f"unexpected completeness warning: {joined}"


@pytest.mark.parametrize("unit_cm", [3.085678e21, 3.0857e21, 3.086e21, 3.0856775814913673e21])
def test_cells_and_centres_share_one_kpc(br, tmp_path: Path, unit_cm: float) -> None:
    """TNG writes its kpc rounded. Cells near the far corner of the box must not move against a centre in ckpc/h or kpc."""
    a, h, box = 1.0, 0.6774, 35000.0
    centre = np.array([28238.4, 19726.8, 4721.01])
    offsets = np.random.default_rng(3).uniform(-40.0, 40.0, (500, 3))
    offsets[0] = 0.0
    path = tmp_path / "cutout.hdf5"
    _write(path, centre + offsets, box, source="TNG50-1 snapshot 99", header_extra={"HubbleParam": h, "ComovingIntegrationOn": 1})
    with h5py.File(path, "r+") as f:
        f["Header"].attrs["UnitLength_in_cm"] = unit_cm
        f["PartType0/Coordinates"][...] = centre + offsets
        sel = json.loads(f["CutoutInfo"].attrs["Selection"])
        f["CutoutInfo"].attrs["Selection"] = json.dumps({**sel, "center_ckpc_h": centre.tolist()})
    for typed in (None, tuple(centre * a / h)):
        meta, arrays = br.load_parttype0_multifile(str(path), center_kpc=typed)[:2]
        local = np.stack([arrays[k] for k in ("x_kpc", "y_kpc", "z_kpc")], 1).astype(np.float64)
        got = local @ np.asarray(meta["file_to_local_basis"])
        want = offsets * a / h
        assert got.shape == want.shape
        assert np.abs(got - want).max() < 2e-5, f"cells lie {np.abs(got - want).max() * 1e3:.2f} pc off (centre typed: {typed is not None})"
        np.testing.assert_allclose(meta["center_kpc"], centre * a / h, rtol=1e-12)
