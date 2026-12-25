"""The smoothing-kernel record the bridge writes: from the file's own metadata, never from values."""

from __future__ import annotations

import io
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

h5py = pytest.importorskip("h5py")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import hdf5_mmap_bridge as bridge  # noqa: E402


def _snapshot(path: Path, *, fields: dict | None = None, header: dict | None = None, groups: dict | None = None) -> str:
    rng = np.random.default_rng(3)
    n = 400
    gas = {
        "Coordinates": rng.uniform(0, 1000, (n, 3)),
        "Velocities": rng.normal(0, 50, (n, 3)),
        "Masses": np.full(n, 1e-4),
        "Density": rng.uniform(1e-7, 1e-6, n),
        "InternalEnergy": np.full(n, 100.0),
        **(fields or {}),
    }
    with h5py.File(path, "w") as f:
        h = f.create_group("Header")
        h.attrs.update(
            {"NumPart_ThisFile": [n, 0, 0, 0, 0, 0], "NumPart_Total": [n, 0, 0, 0, 0, 0], "MassTable": np.zeros(6),
             "Time": 1.0, "Redshift": 0.0, "BoxSize": 1000.0, "HubbleParam": 0.7, "NumFilesPerSnapshot": 1,
             "Omega0": 0.3, "OmegaLambda": 0.7, **(header or {})}
        )
        g = f.create_group("PartType0")
        for k, v in gas.items():
            if v is not None:
                g[k] = v
        for name, attrs in (groups or {}).items():
            f.create_group(name).attrs.update(attrs)
    return str(path)


def _load(path: str, **kw):
    return bridge.load_parttype0_multifile(path, **kw)[:4]


HSML = {"SmoothingLength": np.full(400, 20.0)}
GIZMO = {**HSML, "Metallicity": np.full((400, 11), 0.01), "Potential": np.zeros(400)}


@pytest.mark.parametrize(
    ("kwargs", "kernel", "radius"),
    [
        ({"fields": GIZMO}, "cubic_spline", "stored"),
        ({"fields": GIZMO, "header": {"Kernel_Function_ID": 6}}, "wendland_c2", "stored"),
        ({"fields": GIZMO, "header": {"Kernel_Function_ID": 8}}, "cubic_spline", "unknown"),
        ({"fields": HSML, "header": {"RunLabel": "eagle"}}, "wendland_c2", "stored"),
        ({"fields": HSML, "groups": {"Config": {"WENDLAND_C4_KERNEL": ""}}}, "wendland_c4", "stored"),
        ({"fields": HSML, "groups": {"Config": {"PMGRID": 128}}}, "cubic_spline", "stored"),
    ],
)
def test_particle_codes_name_their_kernel(tmp_path, kwargs, kernel, radius):
    meta, _, _, _ = _load(_snapshot(tmp_path / "s.hdf5", **kwargs))
    assert (meta["gas_kernel"]["kernel"], meta["gas_kernel"]["radius"]) == (kernel, radius)
    assert meta["gas_kernel"]["source"]


OWLS = {**HSML, "ElementAbundance/Hydrogen": np.full(400, 0.75), "SmoothedElementAbundance/Hydrogen": np.full(400, 0.75)}


@pytest.mark.parametrize(
    ("kwargs", "code", "kernel", "assumed"),
    [
        # The field names of a GIZMO file without its name: Gadget-3 writes them too.
        ({"fields": GIZMO}, "GIZMO or Gadget", "cubic_spline", True),
        ({"fields": GIZMO, "header": {"ReadMe": "Feedback in Realistic Environments (FIRE) project"}}, "GIZMO/FIRE-2", "cubic_spline", True),
        ({"fields": GIZMO, "header": {"Kernel_Function_ID": 3}}, "GIZMO/FIRE-2", "cubic_spline", False),
        # Element tables alone are OWLS as much as EAGLE. OWLS densities follow the cubic spline.
        ({"fields": OWLS}, "Gadget-3 (OWLS element tables)", "cubic_spline", True),
        ({"fields": OWLS, "groups": {"RuntimePars": {}, "HashTable": {}}}, "EAGLE (Gadget-3, ANARCHY)", "wendland_c2", False),
    ],
)
def test_a_record_names_only_the_code_the_file_names(tmp_path, kwargs, code, kernel, assumed):
    meta, _, _, _ = _load(_snapshot(tmp_path / "s.hdf5", **kwargs))
    k = meta["gas_kernel"]
    assert (k["code"], k["kernel"], "assumed" in k["source"]) == (code, kernel, assumed)


def test_swift_names_its_kernel(tmp_path):
    with h5py.File(tmp_path / "swift.hdf5", "w") as f:
        f.create_group("Header")
        f.create_group("PartType0")["SmoothingLengths"] = np.ones(4)
        hs = f.create_group("HydroScheme")
        for name, kernel in bridge.SWIFT_KERNEL_IDS.items():
            hs.attrs["Kernel function"] = name
            assert bridge._gas_kernel_record(f, "SWIFT", 13)["kernel"] == kernel
        hs.attrs["Kernel function"] = "Something new"
        assert bridge._gas_kernel_record(f, "SWIFT", 13)["radius"] == "unknown"


@pytest.mark.parametrize(
    "kwargs",
    [
        {"fields": {"GFM_Metallicity": np.full(400, 0.01), "ElectronAbundance": np.ones(400)}},  # AREPO
        {"fields": {**HSML, "GFM_Metallicity": np.full(400, 0.01)}},  # TNG schema, whatever else it holds
        {"fields": {}, "groups": {"Config": {"PMGRID": 128}}},  # no SmoothingLength
        {"fields": HSML, "groups": {"Config": {"VORONOI": ""}}},  # AREPO that writes Gadget's field
    ],
)
def test_cells_and_unidentified_files_get_no_record(tmp_path, kwargs):
    meta, arrays, _, _ = _load(_snapshot(tmp_path / "s.hdf5", **kwargs))
    assert meta["gas_kernel"] is None
    out = io.BytesIO()
    bridge.write_cgs1(out, meta, arrays)
    assert not struct.unpack_from("<I", out.getvalue(), 4 + 4 + 8 + 48 + 4)[0] & bridge.CGS1_FLAG_GAS_KERNEL


def test_strided_load_records_its_factor_and_the_trailer_is_last(tmp_path):
    path = _snapshot(tmp_path / "s.hdf5", fields=GIZMO)
    meta, arrays, stars, stats = _load(path, max_cells=100)
    assert stats["extensive_rescaled"]
    assert meta["gas_kernel"]["sampling_factor"] == stats["stride_factor"] > 1.0
    out = io.BytesIO()
    bridge.write_cgs1(out, meta, arrays, stars)
    blob = json.dumps(meta["gas_kernel"]).encode()
    assert out.getvalue().endswith(struct.pack("<I", len(blob)) + blob)


def test_yt_formats():
    class Ds:
        kernel_name = "cubic"
        num_neighbors = 32
        field_list = [("Gas", "SmoothingLength")]

        def __init__(self, dtype):
            self.dataset_type = dtype

    assert "neighbour 32 computed by yt" in bridge._yt_gas_kernel_record(Ds("tipsy"))["source"]
    assert bridge._yt_gas_kernel_record(Ds("gadget_binary"))["radius"] == "stored"
    assert bridge._yt_gas_kernel_record(Ds("arepo_hdf5")) is None


@pytest.mark.parametrize(("field", "words"), [("Density", "density"), ("Masses", "mass"), ("InternalEnergy", "temperature")])
def test_gas_without_a_physical_field_is_refused_not_filled_in(tmp_path, field, words):
    path = _snapshot(tmp_path / "s.hdf5", fields={field: None})
    with pytest.raises(ValueError, match=f"has no {words}"):
        _load(path)


def test_stars_without_a_mass_are_left_out(tmp_path):
    path = _snapshot(tmp_path / "s.hdf5")
    with h5py.File(path, "a") as f:
        f["PartType4/Coordinates"] = np.full((8, 3), 500.0)
        f["PartType4/GFM_StellarFormationTime"] = np.full(8, 0.5)
    _, _, stars, stats = _load(path)
    assert stars is None or stars["x_kpc"].size == 0
    assert any("stars are not loaded" in w for w in stats["unit_warnings"])


def test_black_holes_without_a_mass_are_left_out(tmp_path):
    path = _snapshot(tmp_path / "s.hdf5")
    with h5py.File(path, "a") as f:
        f["PartType5/Coordinates"] = np.full((2, 3), 500.0)
    warned = []
    args = dict(coord_scale=1.0, mass_scale_msun=1.0, vel_scale=1.0, mdot_scale_msun_yr=1.0, egy_scale_erg=1.0,
                center=np.zeros(3), v_sys=np.zeros(3), rot_mat=np.eye(3), warn=warned.append)
    got = bridge._load_black_holes_multifile([str(path)], **args)
    assert got is None or got["mass_msun"].size == 0
    assert any("Black hole masses not found" in w for w in warned)
